import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import pt from './locales/pt.json';
import es from './locales/es.json';
import vi from './locales/vi.json';
import zhCN from './locales/zh-CN.json';
import zhTW from './locales/zh-TW.json';
import fil from './locales/fil.json';
import id from './locales/id.json';
import hi from './locales/hi.json';
import my from './locales/my.json';
import ru from './locales/ru.json';
import ko from './locales/ko.json';
import bn from './locales/bn.json';
import te from './locales/te.json';
import mr from './locales/mr.json';
import ta from './locales/ta.json';
import gu from './locales/gu.json';
import ur from './locales/ur.json';
import fr from './locales/fr.json';
import de from './locales/de.json';
import ro from './locales/ro.json';
import hu from './locales/hu.json';
import br from './locales/br.json';
import oc from './locales/oc.json';
import gsw from './locales/gsw.json';
import co from './locales/co.json';
import it from './locales/it.json';
import nl from './locales/nl.json';
import uk from './locales/uk.json';

i18n
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      pt: { translation: pt },
      es: { translation: es },
      vi: { translation: vi },
      'zh-CN': { translation: zhCN },
      'zh-TW': { translation: zhTW },
      fil: { translation: fil },
      id: { translation: id },
      hi: { translation: hi },
      my: { translation: my },
      ru: { translation: ru },
      ko: { translation: ko },
      bn: { translation: bn },
      te: { translation: te },
      mr: { translation: mr },
      ta: { translation: ta },
      gu: { translation: gu },
      ur: { translation: ur },
      fr: { translation: fr },
      de: { translation: de },
      ro: { translation: ro },
      hu: { translation: hu },
      br: { translation: br },
      oc: { translation: oc },
      gsw: { translation: gsw },
      co: { translation: co },
      it: { translation: it },
      nl: { translation: nl },
      uk: { translation: uk },
    },
    lng: localStorage.getItem('lang') ?? 'en', // persiste escolha do usuário
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  });

// O <html> acompanha o idioma: o CSS usa isso para o urdu (ver index.css).
const setHtmlLang = (lang: string) => { document.documentElement.lang = lang; };
setHtmlLang(i18n.language);
i18n.on('languageChanged', setHtmlLang);

export default i18n;