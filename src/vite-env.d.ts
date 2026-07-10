/// <reference types="vite/client" />

interface Window {
  __battleDiagnostics?: () => import("./render/BattleScene").BattleSceneDiagnostics;
}
