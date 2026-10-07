'use strict'

const fs = require('node:fs')
const path = require('node:path')
const revision = 'caption-tooltip-4'
const restoredEvent = 'windy-caption-window-restored'
const engineKey = Symbol.for('tabby-windy-quick-commands.caption-tooltip-engine')

// The synchronous native callback must stay in Electron's main/UI thread.
// Renderer callbacks through @electron/remote cannot return a WndProc result.
function createCaptionTooltipEngine(native) {
    const windows = new Map()
    const tooltips = new Set()
    const tooltipSubclassId = 0x57514302
    let creationHook
    let creationCallback
    let tooltipCallback
    const watchTooltip = hwnd => {
        if (tooltips.has(hwnd) || native.className(hwnd) !== 'MicrosoftWindowsTooltip') return
        if (!native.attach(hwnd, tooltipCallback, tooltipSubclassId, 0)) return
        tooltips.add(hwnd)
    }
    const startTooltipWatcher = () => {
        if (creationHook) return
        if (tooltipCallback || creationCallback) stopTooltipWatcher()
        const callback = native.register((hwnd, message, wParam, lParam) => {
            if (message === 0x0082) {
                native.remove(hwnd, callback, tooltipSubclassId)
                tooltips.delete(hwnd)
            }
            const result = native.forward(hwnd, message, wParam, lParam)
            if (message === 0x0046 && native.isShowing(lParam)) {
                for (const state of windows.values()) {
                    if (!native.captionHovered(state.hwnd)) continue
                    // Cancel visibility before display to avoid flickering.
                    native.suppressShow(lParam)
                    break
                }
            }
            return result
        })
        tooltipCallback = callback
        creationCallback = native.registerHook((code, wParam, lParam) => {
            if (code === 3) watchTooltip(wParam) // HCBT_CREATEWND also covers restore/recreation.
            return native.nextHook(code, wParam, lParam)
        })
        creationHook = native.installCreationHook(creationCallback, native.currentThread())
        if (!creationHook) {
            throw new Error('SetWindowsHookExW caption tooltip watcher failed')
        }
        native.listThreadWindows(native.currentThread()).forEach(watchTooltip)
    }
    const stopTooltipWatcher = () => {
        if (creationHook) {
            if (!native.unhook(creationHook)) throw new Error('UnhookWindowsHookEx failed')
            creationHook = undefined
        }
        for (const hwnd of tooltips) {
            if (native.isWindow(hwnd) && !native.remove(hwnd, tooltipCallback, tooltipSubclassId)) {
                // Keep the pinned callback alive if Windows still references it.
                throw new Error('RemoveWindowSubclass tooltip cleanup failed')
            }
            tooltips.delete(hwnd)
        }
        const callbacks = [creationCallback, tooltipCallback].filter(Boolean)
        creationCallback = tooltipCallback = undefined
        if (callbacks.length) native.defer(() => callbacks.forEach(callback => native.unregister(callback)))
    }
    const detach = (windowId, owner) => {
        const state = windows.get(windowId)
        if (state) {
            if (owner !== undefined) {
                if (!state.owners.delete(owner)) return false
                if (state.owners.size) return true
            }
            windows.delete(windowId)
            state.win.webContents?.removeListener('destroyed', state.onDispose)
            state.win.webContents?.removeListener('render-process-gone', state.onDispose)
            state.win.removeListener('closed', state.onDispose)
            state.win.removeListener('restore', state.onRestore)
        }
        if (!windows.size) stopTooltipWatcher()
        return Boolean(state)
    }
    const install = (win, options = {}) => {
        if (!options.windowControlsOverlay) return { installed: false, reason: 'not a WCO window' }
        const owner = options.owner || 'default'
        if (windows.has(win.id)) {
            windows.get(win.id).owners.add(owner)
            return { revision, installed: true, alreadyInstalled: true }
        }
        const handle = win.getNativeWindowHandle()
        const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())
        if (native.windowThread(hwnd) !== native.currentThread()) {
            throw new Error('Caption tooltip fix must run on the window UI thread')
        }
        const state = { win, hwnd, owners: new Set([owner]) }
        state.onDispose = () => {
            try { detach(win.id) } catch (error) { console.error('[quick-commands] Caption tooltip cleanup failed:', error) }
        }
        state.onRestore = () => native.defer(() => {
            if (windows.get(win.id) !== state) return
            native.listThreadWindows(native.currentThread()).forEach(watchTooltip)
            win.webContents?.send?.(restoredEvent)
        })
        windows.set(win.id, state)
        try { startTooltipWatcher() } catch (error) {
            try { detach(win.id) } catch (cleanupError) { console.error('[quick-commands] Caption tooltip cleanup failed:', cleanupError) }
            throw error
        }
        win.webContents?.on('destroyed', state.onDispose)
        win.webContents?.on('render-process-gone', state.onDispose)
        win.once('closed', state.onDispose)
        win.on('restore', state.onRestore)
        return { revision, installed: true }
    }
    return { install, detach }
}

function createNativeBindings(koffi) {
    const common = koffi.load('comctl32.dll')
    const user = koffi.load('user32.dll')
    const kernel = koffi.load('kernel32.dll')
    const callbackType = koffi.proto('intptr_t __stdcall WqcCaptionSubclass(void *hwnd, uint32_t message, uintptr_t wParam, intptr_t lParam, uintptr_t id, uintptr_t data)')
    const hookType = koffi.proto('intptr_t __stdcall WqcCaptionCreateHook(int32_t code, uintptr_t wParam, intptr_t lParam)')
    const enumType = koffi.proto('int32_t __stdcall WqcEnumThreadWindow(void *hwnd, intptr_t data)')
    const windowPosType = koffi.struct('WqcWindowPos', { hwnd: 'void *', hwndInsertAfter: 'void *', x: 'int32_t', y: 'int32_t', cx: 'int32_t', cy: 'int32_t', flags: 'uint32_t' })
    const pointType = koffi.struct('WqcCaptionPoint', { x: 'int32_t', y: 'int32_t' })
    const threadOf = user.func('uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, void *pid)')
    const getClass = user.func('int32_t __stdcall GetClassNameW(void *hwnd, void *buffer, int32_t length)')
    const enumWindows = user.func('int32_t __stdcall EnumThreadWindows(uint32_t thread, WqcEnumThreadWindow *callback, intptr_t data)')
    const getCursor = user.func('int32_t __stdcall GetCursorPos(_Out_ WqcCaptionPoint *point)')
    const windowAtPoint = user.func('void * __stdcall WindowFromPoint(WqcCaptionPoint point)')
    const getAncestor = user.func('void * __stdcall GetAncestor(void *hwnd, uint32_t flags)')
    const isIconic = user.func('int32_t __stdcall IsIconic(void *hwnd)')
    const send = user.func('intptr_t __stdcall SendMessageW(void *hwnd, uint32_t message, uintptr_t wParam, intptr_t lParam)')
    const installHook = user.func('void * __stdcall SetWindowsHookExW(int32_t type, WqcCaptionCreateHook *callback, void *module, uint32_t thread)')
    const nextHook = user.func('intptr_t __stdcall CallNextHookEx(void *hook, int32_t code, uintptr_t wParam, intptr_t lParam)')
    return {
        attach: common.func('int32_t __stdcall SetWindowSubclass(void *hwnd, WqcCaptionSubclass *callback, uintptr_t id, uintptr_t data)'),
        remove: common.func('int32_t __stdcall RemoveWindowSubclass(void *hwnd, WqcCaptionSubclass *callback, uintptr_t id)'),
        forward: common.func('intptr_t __stdcall DefSubclassProc(void *hwnd, uint32_t message, uintptr_t wParam, intptr_t lParam)'),
        windowThread: hwnd => threadOf(hwnd, null),
        currentThread: kernel.func('uint32_t __stdcall GetCurrentThreadId()'),
        register: callback => koffi.register(callback, koffi.pointer(callbackType)),
        unregister: callback => koffi.unregister(callback),
        defer: callback => setImmediate(callback),
        registerHook: callback => koffi.register(callback, koffi.pointer(hookType)),
        installCreationHook: (callback, thread) => installHook(5, callback, null, thread),
        nextHook: (code, wParam, lParam) => nextHook(null, code, wParam, lParam),
        unhook: user.func('int32_t __stdcall UnhookWindowsHookEx(void *hook)'),
        isWindow: user.func('int32_t __stdcall IsWindow(void *hwnd)'),
        className: hwnd => {
            const buffer = Buffer.alloc(512)
            const length = getClass(hwnd, buffer, 256)
            return buffer.toString('utf16le', 0, length * 2)
        },
        listThreadWindows: thread => {
            const result = []
            enumWindows(thread, hwnd => { result.push(hwnd); return 1 }, 0)
            return result
        },
        isShowing: pointer => Boolean(koffi.decode(pointer, windowPosType).flags & 0x0040),
        suppressShow: pointer => {
            const position = koffi.decode(pointer, windowPosType)
            position.flags = (position.flags & ~0x0040) | 0x0080
            koffi.encode(pointer, windowPosType, position)
        },
        captionHovered: hwnd => {
            if (isIconic(hwnd)) return false
            const point = {}
            if (!getCursor(point) || getAncestor(windowAtPoint(point), 2) !== hwnd) return false
            const packed = (BigInt(point.x & 0xffff) | (BigInt(point.y & 0xffff) << 16n))
            return [8, 9, 20].includes(Number(send(hwnd, 0x0084, 0, packed)))
        },
    }
}

function getEngine(runtimeDirectory) {
    if (globalThis[engineKey]) return globalThis[engineKey]
    if (process.platform !== 'win32' || process.type !== 'browser') {
        throw new Error('Caption tooltip fix requires the Windows Electron main process')
    }
    const nativeFile = path.join('build/koffi', `win32_${process.arch}`, 'koffi.node')
    let source = path.join(__dirname, 'koffi')
    let binary = path.join(source, nativeFile)
    if (!fs.existsSync(binary)) {
        source = path.dirname(require.resolve('koffi'))
        binary = path.join(path.dirname(require.resolve(`@koromix/koffi-win32-${process.arch}`)), `win32_${process.arch}`, 'koffi.node')
    }
    const version = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version
    const cached = path.join(runtimeDirectory, 'native-runtime', version, process.arch)
    // Loading from plugin data keeps the installed plugin files replaceable.
    fs.cpSync(source, cached, { recursive: true, force: false })
    const cachedBinary = path.join(cached, nativeFile)
    if (!fs.existsSync(cachedBinary)) {
        fs.mkdirSync(path.dirname(cachedBinary), { recursive: true })
        fs.copyFileSync(binary, cachedBinary)
    }
    globalThis[engineKey] = createCaptionTooltipEngine(createNativeBindings(require(cached)))
    return globalThis[engineKey]
}

exports.installForWindowId = (windowId, options) => {
    const win = require('electron').BrowserWindow.fromId(windowId)
    if (!win) throw new Error('Tabby window no longer exists')
    return getEngine(options.runtimeDirectory).install(win, options)
}
exports.detachForWindowId = (windowId, owner) => globalThis[engineKey]?.detach(windowId, owner) || false
exports.createCaptionTooltipEngine = createCaptionTooltipEngine
exports.createNativeBindings = createNativeBindings
