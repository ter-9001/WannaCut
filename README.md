# 🚀 WannaCut - Professional Open Core Video Editor

[![Reddit Community](https://img.shields.io/badge/Reddit-r%2FWannaCut-FF4500?style=flat-square&logo=reddit&logoColor=white)](https://www.reddit.com/r/WannaCut/)
[![YouTube Channel](https://img.shields.io/badge/YouTube-@WannaCutVideoEditor-FF0000?style=flat-square&logo=youtube&logoColor=white)](https://www.youtube.com/@WannaCutVideoEditor)
[![License](https://img.shields.io/badge/license-GNU-RED?style=flat-square)](./LICENSE)

**WannaCut** is a high-performance, lightweight video editor built for the modern creator. Combining the safety of **Rust** (Tauri) with the flexibility of **React**, it offers a professional-grade timeline experience without the bloat of traditional editors.

**This is Free CapCut available for Linux and Windows. More complete than other projects in the community: So give a star to the project if you like.** **I am accepting recommendations**

<br>

> [!CAUTION]
> ### ⚡ What's new in 0.4.2: a faster, lighter WannaCut
>
> WannaCut has been heavily optimized in this version:
>
> - **Fluid preview:** much smoother playback, even on timelines with many quick cuts.
> - **Much lower RAM usage:** the editor now needs far less memory to run your projects.
> - **Video proxy system:** lightweight copies of your videos are created automatically in the background to keep editing fluid. Exports always use your original files, at full quality.
>
> **NOW ALSO ON <img src="./img_readme/flatpak.svg" alt="" width="18" height="18" align="absmiddle" /> FLATPAK AND <img src="./img_readme/windows.svg" alt="" width="18" height="18" align="absmiddle" /> WINDOWS**

<br>

<p align="left">
  <a href="https://wannacut.app/">
    <img src="https://wannacut.app/logoWannaCut.png" alt="WannaCut" width="120" height="120" />
  </a>
</p>

### **Status:** 🛠️ _Version 0.4.2_ **Under Development ❗❗❗** _(Beta)_

----------

## 📸 Project Glimpse

**Project Manager**

![Texto Alternativo](./img_readme/home.png)

**Professional Timeline**

![Texto Alternativo](./img_readme/main.png)

**Clips's Context Menu and Keyframes**

![Texto Alternativo](./img_readme/Clip's_context_menu_with_keyframes.png)

![Texto Alternativo](./img_readme/Keyframes.png)

**Fadein and out:**

![Texto Alternativo](./img_readme/fadeinout.png)

**Effects for video and audio:**

![Texto Alternativo](./img_readme/main2.png)

----------

## ✨ Current Features

-   [x] **Smart Project Manager:** Workspace-based file system to organize all your productions.
    
-   [x] **Multi-Track Timeline:** Resizable and vertical-scrolling timeline with dynamic track management.
    
-   [x] **Pro Playback System:** `requestAnimationFrame` driven playhead with sub-second timecode precision.
    
-   [x] **Infinite History (100+ Steps):** Robust Undo/Redo system protecting your creative process.
    
-   [x] **Intelligent Manipulation:**
    
    -   Precision **Split (S)** tool.
    -   Multi-select clips and assets for bulk actions.
    -   **Magnetic Snapping:** Magnetic timeline for perfect alignment.

-   [x] **Easy Fadein and Out:** Easy Fade In and Out (for video and audio) moving the corners of the clips.
        
-   [x] **Scale Controls:** Dynamic zoom (Ctrl/Alt + Scroll) and resizable UI panels.
    
-   [x] **Asset Purge:** Automatic cleaning of unused tracks to keep the workspace optimized.

-   [x] **Separate Audio:** Separate or Recover Audio with one click.

-   [x] **Keyframable Volume, Opacity and Speed:** Change Volume, Speed and Opacity using Keyframes. Keyframes that are not speed-related automatically sync with the time distortion caused by speed adjustments.

-   [x] **Sub-clips:** Create subclips before importing them into the project.

-   [x] **Web Media Linker:** Quick network integration to stream or fetch cloud-stored public video links directly into your active project timeline.

-   [x] **Drag & Drop Trimming:** Resizing clips directly on the timeline edges.
    
-   [x] **Audio Waveforms:** Visual representation of audio tracks for sync.
    
-   [x] **Export Engine:** Native rendering via MoviePy.
    
-   [x] **Transition Library:** Fade-ins, cuts, and visual effects.    

-   [x] **Silent Notification System:** A system of notifications that appears only when you click on the bell (_right corner_).

-   [x] **Video and Audio effects:** Video effects like Glitch RGB, Camera Shake, Blur, and Audio Effects like Microphone and Alien.

-   [x] **Smart Edge Navigation:** Dedicated shortcuts to instantly jump between clip edges (edit points) for fast timeline traversal.

----------

## 🛠️ Built With

-   **Tauri:** High-performance desktop framework.
-   **React + TypeScript:** For a type-safe and reactive UI.
-   **Tailwind CSS:** Professional-grade styling.
-   **Lucide React:** Beautiful and consistent iconography.
-   **Framer Motion:** Smooth transitions and UI feedback.

----------

### 💻 Installation

Just go to the [WannaCut Website](https://wannacut.app) and follow the instructions.

#### 🛠️ NEED HELP

> Need help or want to report bugs? [Join our Reddit Community](https://www.reddit.com/r/WannaCut/)
>
> Want to learn how to use WannaCut? [Watch our YouTube Channel](https://www.youtube.com/@WannaCutVideoEditor)

----------

## 🗺️ Roadmap (Upcoming Features)

-   [ ] **GPU Rendering:** Export videos faster using your graphics card, with automatic fallback to the processor. On Linux, the chosen card also draws the interface and the preview.

-   [ ] **24 New Languages:** Japanese, Arabic, Persian, Turkish, Thai, Malay, Polish, Bengali, Telugu, Marathi, Tamil, Gujarati, Urdu, French, German, Italian, Dutch, Romanian, Hungarian, Ukrainian, Breton, Occitan, Alsatian and Corsican, for a total of 36.

-   [ ] **Integrated Browser:** Search the web side by side with the preview and add images and YouTube videos to your project, or straight to the timeline at the current time. Available first on Linux.

-   [ ] **5 Clip Transitions:** Dissolve, Smooth Push, Cube Flip and more, with adjustable duration on each side and the same result in the preview and in the exported video.

-   [ ] **More Effects:** A larger library of video and audio effects to give your edits more style.

-   [ ] **Audio Equalizer:** Adjust bass, mids and treble of each clip to make voices clearer and music sound better.

----------

## ⚖️ License

WannaCut is open-core software licensed under the **GNU AGPLv3**.