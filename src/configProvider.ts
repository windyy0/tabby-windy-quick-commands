import { ConfigProvider } from 'tabby-core'
import { pluginIdentity } from './pluginIdentity'
export { defaultCommands, defaultQuickCommandsConfig, createDefaultQuickCommandsConfig } from './defaults'

/** @hidden */
export class QuickCommandsConfigProvider extends ConfigProvider {
    defaults = {
        [pluginIdentity.focusHotkeysConfigKey]: null,
        hotkeys: {
            [pluginIdentity.toggleHotkeyId]: [],
            // Keep the former custom action addressable long enough to migrate
            // existing bindings to Tabby's standard settings-tab action.
            [pluginIdentity.legacySettingsHotkeyId]: [],
            // Null exposes any old binding for migration without registering a default in Tabby.
            [pluginIdentity.legacyFocusHotkeyId]: null,
            [pluginIdentity.hintsHotkeyId]: ['Ctrl-Alt-H'],
        },
    }
}
