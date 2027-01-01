//! Arquivos temporários da exportação, dentro da pasta do projeto.
//!
//! Os trechos já codificados ficam guardados quando a exportação falha ou é
//! interrompida. A próxima os reaproveita se nada que afeta a imagem tiver mudado.
//! A pasta export_frames é de versões que gravavam cada quadro em PNG: só é apagada.

use std::path::{Path, PathBuf};

const SEGMENTS: &str = "export_segments";
const PROJECT_STATE: &str = "project_state.txt";

fn remove_frames_and_mixes(project: &Path) {
    let _ = std::fs::remove_dir_all(project.join("export_frames"));
    for file in ["export_video_only.mp4", "export_audio_mix.wav"] {
        let _ = std::fs::remove_file(project.join(file));
    }
}

/// Tamanho e data das mídias citadas em `state`: um arquivo pode ser trocado por
/// outro com o mesmo nome sem que o projeto mude.
fn media_stamps(project: &Path, state: &str) -> String {
    let mut stamps: Vec<String> = std::fs::read_dir(project.join("videos"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            // Como aparece no JSON, com as aspas escapadas.
            let quoted = serde_json::to_string(&name).ok()?;
            if !state.contains(quoted.trim_matches('"')) {
                return None;
            }
            let info = entry.metadata().ok()?;
            Some(format!("{name} {} {:?}", info.len(), info.modified().ok()?))
        })
        .collect();
    stamps.sort();
    stamps.join("\n")
}

/// Limpa as sobras da exportação anterior e devolve os trechos que podem ser
/// reaproveitados (ex.: "seg_000002.mp4").
fn prepare(project: &Path, state: &str) -> Result<Vec<String>, String> {
    remove_frames_and_mixes(project);

    let state = format!("{state}\n{}", media_stamps(project, state));
    let segments = project.join(SEGMENTS);
    let state_file = segments.join(PROJECT_STATE);
    if std::fs::read_to_string(&state_file).is_ok_and(|previous| previous == state) {
        return Ok(std::fs::read_dir(&segments)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with("seg_") && name.ends_with(".mp4"))
            .collect());
    }

    if segments.exists() {
        std::fs::remove_dir_all(&segments).map_err(|e| e.to_string())?;
    }
    std::fs::create_dir_all(&segments).map_err(|e| e.to_string())?;
    std::fs::write(&state_file, state).map_err(|e| e.to_string())?;
    Ok(vec![])
}

/// Onde o ffmpeg grava o trecho. O nome só vira definitivo em `finish_segment`, então
/// um trecho pela metade nunca é reaproveitado.
pub fn partial_segment(segment: &Path) -> PathBuf {
    let name = segment.file_name().unwrap_or_default().to_string_lossy();
    segment.with_file_name(format!("partial_{name}"))
}

pub fn finish_segment(segment: &Path) -> Result<(), String> {
    let partial = partial_segment(segment);
    // Garante o conteúdo no disco antes do nome, para o caso de faltar energia.
    std::fs::File::open(&partial)
        .and_then(|file| file.sync_all())
        .and_then(|_| std::fs::rename(&partial, segment))
        .map_err(|e| format!("Erro ao salvar o trecho: {e}"))
}

/// `state`: tudo do projeto que afeta a imagem, em JSON.
#[tauri::command]
pub async fn prepare_export_files(
    app: tauri::AppHandle,
    project_path: String,
    state: String,
) -> Result<Vec<String>, String> {
    // Outra versão do app pode desenhar os efeitos de outro jeito.
    let state = format!("{}\n{state}", app.package_info().version);
    prepare(Path::new(&project_path), &state)
}

/// Apaga o que uma exportação que não terminou deixa no projeto.
#[tauri::command]
pub async fn discard_export_files(project_path: String, keep_segments: bool) {
    let project = Path::new(&project_path);
    remove_frames_and_mixes(project);
    if !keep_segments {
        let _ = std::fs::remove_dir_all(project.join(SEGMENTS));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_segments_only_when_nothing_changed() {
        let project = std::env::temp_dir().join(format!("wannacut-export-{}", std::process::id()));
        let segments = project.join(SEGMENTS);
        std::fs::create_dir_all(project.join("videos")).unwrap();
        std::fs::create_dir_all(project.join("export_frames/seg_000001")).unwrap();
        std::fs::write(project.join("export_frames/seg_000001/000999.png"), "velho").unwrap();
        std::fs::write(project.join("videos/a \"1\".mp4"), "original").unwrap();
        let state = r#"{"clips":[{"name":"a \"1\".mp4"}]}"#;
        let finish = |name: &str| {
            std::fs::write(partial_segment(&segments.join(name)), "x").unwrap();
            finish_segment(&segments.join(name)).unwrap();
        };

        assert!(prepare(&project, state).unwrap().is_empty());
        assert!(!project.join("export_frames").exists());

        // Só o trecho terminado volta, não o que ficou pela metade.
        finish("seg_000000.mp4");
        std::fs::write(partial_segment(&segments.join("seg_000001.mp4")), "x").unwrap();
        assert_eq!(prepare(&project, state).unwrap(), ["seg_000000.mp4"]);

        // Uma mídia que o projeto não usa não interfere.
        std::fs::write(project.join("videos/outra.mp4"), "x").unwrap();
        assert_eq!(prepare(&project, state).unwrap().len(), 1);

        // Mesmo nome, outro arquivo.
        std::fs::write(project.join("videos/a \"1\".mp4"), "trocado por outro").unwrap();
        assert!(prepare(&project, state).unwrap().is_empty());
        assert!(!segments.join("seg_000000.mp4").exists());

        finish("seg_000000.mp4");
        assert!(prepare(&project, "outro projeto").unwrap().is_empty());
        std::fs::remove_dir_all(project).unwrap();
    }
}
