import * as fs from 'fs'
import * as path from 'path'
import { BootstrapData } from 'tabby-core'
import { pluginIdentity } from './pluginIdentity'
import { WindowControlsOverlayLike, windowControlsRestoredEvent } from './windowControlsOverlay'

interface CaptionFixModule {
    installForWindowId (id: number, options: { windowControlsOverlay: boolean, runtimeDirectory: string, owner: string }): unknown
    detachForWindowId (id: number, owner: string): void
}

let initialized = false

export function initializeCaptionTooltipFix (bootstrap: BootstrapData, configPath: string | null, frame?: string): void {
    if (initialized || process.platform !== 'win32' || frame === 'native') return
    const overlay = (navigator as Navigator & {
        windowControlsOverlay?: WindowControlsOverlayLike
    }).windowControlsOverlay
    if (!overlay || !configPath) return
    initialized = true
    const installed = bootstrap.installedPlugins.find(plugin => plugin.packageName === pluginIdentity.packageName)
    const candidates = [
        installed?.path,
        bootstrap.userPluginsPath && path.join(bootstrap.userPluginsPath, 'node_modules', pluginIdentity.packageName),
        path.join(path.dirname(configPath), 'plugins', 'node_modules', pluginIdentity.packageName),
    ].filter(Boolean).map(root => path.join(root!, 'dist', 'native', 'caption-tooltip.cjs'))
    let helper: CaptionFixModule | undefined
    const onRestore = () => window.dispatchEvent(new Event(windowControlsRestoredEvent))
    const install = () => {
        if (!overlay.visible) return
        overlay.removeEventListener('geometrychange', install)
        try {
            const helperPath = candidates.find(candidate => fs.existsSync(candidate))
            if (!helperPath) throw new Error('Caption tooltip helper was not packaged')
            const remote = require('@electron/remote')
            // The synchronous native callbacks must run in the main process.
            const mainProcess = remote.getGlobal('process')
            if (typeof mainProcess.getBuiltinModule !== 'function') {
                throw new Error('Caption tooltip fix needs Node process.getBuiltinModule in the Tabby main process')
            }
            const mainRequire = mainProcess.getBuiltinModule('module').createRequire(helperPath)
            helper = mainRequire(helperPath) as CaptionFixModule
            const ipc = require('electron').ipcRenderer
            const result = helper.installForWindowId(bootstrap.windowID, {
                windowControlsOverlay: true,
                runtimeDirectory: path.join(path.dirname(configPath), pluginIdentity.dataDirectory),
                owner: pluginIdentity.packageName,
            })
            ipc.on(windowControlsRestoredEvent, onRestore)
            window.addEventListener('unload', () => {
                ipc.removeListener(windowControlsRestoredEvent, onRestore)
                try { helper?.detachForWindowId(bootstrap.windowID, pluginIdentity.packageName) } catch (_) { /* Window closure also cleans up. */ }
            })
            console.info('[quick-commands] Caption tooltip fix:', result)
        } catch (error) {
            console.error('[quick-commands] Caption tooltip fix failed:', error)
        }
    }
    overlay.addEventListener('geometrychange', install)
    install()
}
