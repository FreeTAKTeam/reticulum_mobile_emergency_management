/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
  /** "1" adds the Vehicle HUD demonstration to a developer build. */
  readonly VITE_HUD_DEMO?: string;
  readonly VITE_RUNTIME_PROFILE?: "web" | "mobile";
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
