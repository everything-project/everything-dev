import type { Messages } from "@lingui/core";
import { compileMessageOrThrow } from "@lingui/message-utils/compileMessage";

export const APP_LOCALES = ["en", "es", "fr", "zh"] as const;
export type AppLocale = (typeof APP_LOCALES)[number];
export const DEFAULT_APP_LOCALE: AppLocale = "en";
export const APP_LOCALE_COOKIE = "app_locale";
export const APP_LOCALE_LABELS: Record<AppLocale, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  zh: "中文",
};

const englishPublicMessages = {
  "nav.home": "everything.dev home",
  "nav.main": "Main navigation",
  "nav.docs": "Docs",
  "nav.about": "About",
  "nav.start": "Start",
  "nav.modules": "Modules",
  "nav.agents": "For agents",
  "nav.menu": "Open menu",
  "nav.signIn": "Sign in",
  "nav.account": "Account",
  "nav.theme.light": "Switch to light theme",
  "nav.theme.dark": "Switch to dark theme",
  "footer.navigation": "Footer",
  "footer.language": "Language",
  "footer.about": "About",
  "footer.docs": "Docs",
  "footer.ecosystem":
    "everything.dev is the developer platform and experimental console of the {project}.",
  "footer.skill": "For agents",
  "network.switch": "Switch to {network}",
  "network.mainnet": "Mainnet",
  "network.testnet": "Testnet",
} as const;

export const englishAppMessages = {
  ...englishPublicMessages,
  "error.apiConnection.title": "Can't reach the API",
  "error.apiConnection.description": "The API is currently unavailable. Please try again later.",
} as const;

export type AppMessageId = keyof typeof englishAppMessages;
export type AppTranslator = (id: AppMessageId, values?: Record<string, string | number>) => string;

const spanishAppMessages = {
  "nav.home": "Inicio de everything.dev",
  "nav.main": "Navegación principal",
  "nav.docs": "Documentación",
  "nav.about": "Acerca de",
  "nav.start": "Empezar",
  "nav.modules": "Módulos",
  "nav.agents": "Agentes",
  "nav.menu": "Abrir menú",
  "nav.signIn": "Iniciar sesión",
  "nav.account": "Cuenta",
  "nav.theme.light": "Cambiar al tema claro",
  "nav.theme.dark": "Cambiar al tema oscuro",
  "footer.navigation": "Pie de página",
  "footer.language": "Idioma",
  "footer.about": "Acerca de",
  "footer.docs": "Documentación",
  "footer.ecosystem":
    "everything.dev es la plataforma de desarrolladores y la consola experimental del {project}.",
  "footer.skill": "Agentes",
  "network.switch": "Cambiar a {network}",
  "network.mainnet": "Red principal",
  "network.testnet": "Red de pruebas",
  "error.apiConnection.title": "No se puede conectar con la API",
  "error.apiConnection.description":
    "La API no está disponible en este momento. Inténtalo de nuevo más tarde.",
} satisfies Record<AppMessageId, string>;

const frenchAppMessages = {
  "nav.home": "Accueil everything.dev",
  "nav.main": "Navigation principale",
  "nav.docs": "Documentation",
  "nav.about": "À propos",
  "nav.start": "Démarrer",
  "nav.modules": "Modules",
  "nav.agents": "Agents",
  "nav.menu": "Ouvrir le menu",
  "nav.signIn": "Se connecter",
  "nav.account": "Compte",
  "nav.theme.light": "Passer au thème clair",
  "nav.theme.dark": "Passer au thème sombre",
  "footer.navigation": "Pied de page",
  "footer.language": "Langue",
  "footer.about": "À propos",
  "footer.docs": "Documentation",
  "footer.ecosystem":
    "everything.dev est la plateforme développeurs et la console expérimentale du {project}.",
  "footer.skill": "Agents",
  "network.switch": "Passer à {network}",
  "network.mainnet": "Réseau principal",
  "network.testnet": "Réseau de test",
  "error.apiConnection.title": "Impossible de joindre l'API",
  "error.apiConnection.description":
    "L'API est actuellement indisponible. Veuillez réessayer plus tard.",
} satisfies Record<AppMessageId, string>;

const chineseAppMessages = {
  "nav.home": "everything.dev 首页",
  "nav.main": "主导航",
  "nav.docs": "文档",
  "nav.about": "关于",
  "nav.start": "开始",
  "nav.modules": "模块",
  "nav.agents": "智能体",
  "nav.menu": "打开菜单",
  "nav.signIn": "登录",
  "nav.account": "账户",
  "nav.theme.light": "切换到浅色主题",
  "nav.theme.dark": "切换到深色主题",
  "footer.navigation": "页脚",
  "footer.language": "语言",
  "footer.about": "关于",
  "footer.docs": "文档",
  "footer.ecosystem": "everything.dev 是 {project} 的开发者平台与实验控制台。",
  "footer.skill": "智能体",
  "network.switch": "切换到{network}",
  "network.mainnet": "主网",
  "network.testnet": "测试网",
  "error.apiConnection.title": "无法连接 API",
  "error.apiConnection.description": "API 目前不可用。请稍后重试。",
} satisfies Record<AppMessageId, string>;

const translatedMessages: Record<AppLocale, Partial<Record<AppMessageId, string>>> = {
  en: {},
  es: spanishAppMessages,
  fr: frenchAppMessages,
  zh: chineseAppMessages,
};

export function getAppMessages(locale: AppLocale): Messages {
  return Object.fromEntries(
    Object.entries({ ...englishAppMessages, ...translatedMessages[locale] }).map(
      ([id, message]) => [
        id,
        typeof message === "string" ? compileMessageOrThrow(message) : message,
      ],
    ),
  );
}
