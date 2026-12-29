// Shared by both entry points. These dependencies change at different rates
// and config parsers / Markdown must not pull each other into a cold start.
export function workbenchChunks(id: string) {
  if (id.includes('commonjsHelpers') || /\/node_modules\/(?:react|react-dom|scheduler)\//.test(id))
    return 'react'
  if (/\/node_modules\/(?:jsonc-parser|smol-toml)\//.test(id)) return 'tool-config'
  if (/\/node_modules\/(?:react-markdown|remark-gfm|remark-math)\//.test(id)) return 'markdown'
}

// Keep the browser's default route to three scripts: first-paint appearance,
// the shell with React, and the first chat screen. The Plaza also uses account, model preference
// and toolbar helpers, so those belong to the shell, never the chat route.
// Only explicitly selected modules move. Rollup otherwise pulls the entire
// re-export graph (including the optional tools) into the same manual chunk.
const shell = [
  /\/web-pwa\/(?:index\.html$|src\/)/,
  /^\0vite\/(?:preload-helper|modulepreload-polyfill)\.js$/,
  /\/core-sdk\/src\/(?:api-client|attachments|billing-expr|bounded|catalog|collaboration|cost-estimator|dedicated|health|ledger|model-groups|network-policy|pricing-cache|pricing|privacy|reasoning-levels|reasoning|retrieval|sample-catalog|search|security|sync-policy|task-state|tokenStatus|turns)\.ts$/,
  /\/platform-bridge\/src\/(?:async-tasks|capabilities|history-store|index|jobs|local-db|project-index|sync-policy|web-storage|web)\.ts$/,
  /\/app-shell\/src\/(?:appearance|appearance-state|AppShell|context|gateway|GatewayActions|ledger|Navigation|OptionalPanel|personal|profiles|routes|ShellFeedback|useSession|useTaskMonitor|knowledge\/templateVars|workbench\/(?:usePreferences|recorder))\.tsx?$/,
  /\/ui-kit\/src\/(?:AstelumePrismLogo|components|ModalDrawer|OpticalCheckbox|OpticalTooltip|Toast)\.tsx$/,
  /\/lucide-react\/dist\/esm\/(?!icons\/)/,
  /\/icons\/(?:globe|download|layout-grid|house|boxes|cable|settings|unplug|network|message-square-text|images|key-round|triangle-exclamation-point|flask-conical|monitor-smartphone|book-open|wallet|circle-question-mark|panel-left-close|panel-left-open|ellipsis|circle-x|code-xml|log-out|circle-check|info|search|arrow-up-right|loader-circle|x|chevron-down)\.mjs$/,
  /\/icons\/(?:user-round|mic|square|check|star|pencil|plus|activity|clock-3|workflow|sliders-horizontal|arrow-up|columns-3|arrow-down|minus|message-square|brain|chevron-up)\.mjs$/,
]
const chat = [
  /\/app-shell\/src\/(?:quickModels|reasoningPreferences|SessionBar)\.tsx?$/,
  /\/workbench\/(?:Composer|useConversations|Workbench|HistoryPanel|TranscriptTools|Voice|Usage|useTools|useMobile|queue|useRetrieval|paste|Threads|Companion|Persistent|sessionUsage|slashToken|useHistory|run|ModelStudio|artifacts|metrics|review|historyActions|streamUsage|fences|ReasoningCapsule)\.tsx?$/,
  /\/ui-kit\/src\/reasoning-labels\.ts$/,
  /\/icons\/(?:audio-lines|bug|view|square-pen|list-ordered|pin|folder-plus|scissors|wrench|cloud-upload|square-code|paperclip|panel-right-close|folder|git-branch|menu|at-sign|sparkles)\.mjs$/,
]
export function webWorkbenchChunks(id: string) {
  const common = workbenchChunks(id)
  if (common) return common === 'react' ? 'index' : common
  if (shell.some((rule) => rule.test(id))) return 'index'
  if (chat.some((rule) => rule.test(id))) return 'Workbench'
}
