const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createCaptionTooltipEngine, createNativeBindings } = require('../src/native/caption-tooltip.cjs')

function fixture({ sameThread = true, attach = true, hook = true } = {}) {
    const deferred = []
    const callbacks = new Map()
    const active = new Set()
    const alive = new Set([42n])
    const classes = new Map([[77n, 'MicrosoftWindowsTooltip'], [78n, 'Chrome_WidgetWin_1']])
    const calls = { forwarded: [], removed: 0, released: 0, attached: 0, hooked: 0, unhooked: 0, events: [] }
    const win = Object.assign(new EventEmitter(), {
        id: 1,
        webContents: Object.assign(new EventEmitter(), { send: event => calls.events.push(event) }),
        getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(42n); return handle },
    })
    let createCallback
    let hovered = true
    const native = {
        windowThread: () => sameThread ? 5 : 6,
        currentThread: () => 5,
        register: fn => { active.add(fn); return fn },
        registerHook: fn => { active.add(fn); createCallback = fn; return fn },
        attach: (hwnd, callback) => { calls.attached++; if (attach) callbacks.set(hwnd, callback); return attach },
        remove: (hwnd, callback) => { calls.removed++; if (callbacks.get(hwnd) !== callback) return false; callbacks.delete(hwnd); return true },
        unregister: callback => { assert(active.delete(callback), 'Each pinned callback must be released exactly once'); calls.released++ },
        forward: (...args) => { calls.forwarded.push(args); return 71 },
        defer: fn => deferred.push(fn),
        installCreationHook: () => { calls.hooked++; return hook ? 99n : null },
        nextHook: () => 0,
        unhook: () => { calls.unhooked++; return true },
        listThreadWindows: () => [...alive],
        className: hwnd => classes.get(hwnd),
        isWindow: hwnd => alive.has(hwnd),
        captionHovered: () => hovered,
        isShowing: position => Boolean(position.flags & 0x40),
        suppressShow: position => { position.flags = (position.flags & ~0x40) | 0x80 },
    }
    const engine = createCaptionTooltipEngine(native)
    return { engine, native, win, calls, callbacks, classes, active,
        message: (hwnd, msg, hit = 8, data = {}) => {
            const result = callbacks.get(hwnd)(hwnd, msg, hit, data)
            if (msg === 0x82) alive.delete(hwnd)
            return result
        },
        create: (hwnd, code = 3) => { if (code === 3) alive.add(hwnd); return createCallback(code, hwnd, 0) },
        setHovered: value => { hovered = value },
        flush: () => { while (deferred.length) deferred.shift()() } }
}

{
    const f = fixture()
    assert.equal(f.engine.install(f.win, {}).installed, false)
    assert.equal(f.calls.attached, 0)
    assert.equal(f.engine.install(f.win, { windowControlsOverlay: true }).installed, true)
    assert.equal(f.engine.install(f.win, { windowControlsOverlay: true }).alreadyInstalled, true)
    assert.equal(f.calls.hooked, 1)
    assert(!f.callbacks.has(42n), 'The main window must not be subclassed')
    f.create(78n)
    assert.equal(f.calls.attached, 0, 'Chromium menus/popovers must not be subclassed')
    assert.equal(f.create(77n, -1), 0)
    assert(!f.callbacks.has(77n), 'Negative CBT codes must only be passed to the next hook')
    f.create(77n)
    f.create(77n)
    assert.equal(f.calls.attached, 1, 'A tooltip must not be subclassed twice')
    for (const msg of [0x84, 0xa0, 0xa1, 0xa2, 0x200, 0x201, 0x202, 0x2a0, 0x2a1, 0x2a2, 0x112]) {
        assert.equal(f.message(77n, msg), 71, 'Tooltip messages must reach the original procedure')
    }
    const show = { flags: 0x40 | 0x10 | 0x04 }
    assert.equal(f.message(77n, 0x46, 0, show), 71)
    assert.equal(show.flags, 0x80 | 0x10 | 0x04, 'Caption tooltip must be suppressed before display, preserving other WINDOWPOS flags')
    f.setHovered(false)
    const otherTooltip = { flags: 0x40 }
    f.message(77n, 0x46, 0, otherTooltip)
    assert.equal(otherTooltip.flags, 0x40, 'Tooltips outside caption controls must remain usable')
    f.setHovered(true)
    f.message(77n, 0x82)
    assert(!f.callbacks.has(77n))
    f.win.emit('restore')
    f.flush()
    assert.deepEqual(f.calls.events, ['windy-caption-window-restored'])
    f.classes.set(79n, 'MicrosoftWindowsTooltip')
    f.create(79n)
    const restoredShow = { flags: 0x40 }
    f.message(79n, 0x46, 0, restoredShow)
    assert.equal(restoredShow.flags, 0x80, 'A tooltip recreated after minimize/restore must still be suppressed')
    const releasedBefore = f.calls.released
    f.win.webContents.emit('did-start-loading')
    assert.equal(f.calls.unhooked, 0, 'Loading resources or subframes must not disable caption filtering')
    f.win.webContents.emit('destroyed')
    assert.equal(f.calls.unhooked, 1)
    assert.equal(f.calls.released, releasedBefore, 'Callbacks must remain pinned until native invocations return')
    f.flush()
    assert.equal(f.calls.released, releasedBefore + 2)
    f.win.emit('closed')
    f.flush()
    assert.equal(f.calls.released, releasedBefore + 2, 'Cleanup must release each callback once')
}
{
    const f = fixture()
    f.engine.install(f.win, { windowControlsOverlay: true, owner: 'stable' })
    f.engine.install(f.win, { windowControlsOverlay: true, owner: 'dev' })
    f.create(77n)
    assert.equal(f.calls.hooked, 1, 'Stable and Dev must share one watcher in the same window')
    assert.equal(f.engine.detach(f.win.id, 'unknown'), false)
    f.engine.detach(f.win.id, 'stable')
    const show = { flags: 0x40 }
    f.message(77n, 0x46, 0, show)
    assert.equal(show.flags, 0x80, 'Detaching stable must preserve filtering while Dev still owns it')
    assert.equal(f.calls.unhooked, 0)
    f.engine.detach(f.win.id, 'dev')
    f.flush()
    assert.equal(f.active.size, 0)
}
{
    const f = fixture()
    f.engine.install(f.win, { windowControlsOverlay: true })
    f.win.webContents.emit('render-process-gone')
    f.flush()
    assert.equal(f.active.size, 0, 'A renderer crash must clean up native callbacks')
    f.engine.install(f.win, { windowControlsOverlay: true })
    f.win.emit('closed')
    f.flush()
    assert.equal(f.active.size, 0, 'A restarted renderer must support a new install and cleanup')
}
for (const retry of ['install', 'detach']) {
    const f = fixture()
    f.engine.install(f.win, { windowControlsOverlay: true })
    f.create(77n)
    const oldCallback = f.callbacks.get(77n)
    const remove = f.native.remove
    f.native.remove = () => false
    assert.throws(() => f.engine.detach(f.win.id), /RemoveWindowSubclass/)
    f.flush()
    assert.equal(f.active.size, 2, 'Failed cleanup must retain callbacks still referenced by Windows')
    f.native.remove = remove
    if (retry === 'install') {
        f.engine.install(f.win, { windowControlsOverlay: true })
        assert.notEqual(f.callbacks.get(77n), oldCallback, 'Reinstall must finish old cleanup and watch existing tooltips again')
        f.flush()
        assert.equal(f.active.size, 2, 'Reinstall must release the old callbacks')
        const show = { flags: 0x40 }
        f.message(77n, 0x46, 0, show)
        assert.equal(show.flags, 0x80)
    }
    f.engine.detach(f.win.id)
    f.flush()
    assert.equal(f.active.size, 0, 'Cleanup must recover after the native API recovers')
}
{
    const f = fixture()
    f.engine.install(f.win, { windowControlsOverlay: true })
    f.create(77n)
    const unhook = f.native.unhook
    f.native.unhook = () => false
    assert.throws(() => f.engine.detach(f.win.id), /UnhookWindowsHookEx/)
    f.flush()
    assert.equal(f.active.size, 2)
    f.native.unhook = unhook
    f.engine.install(f.win, { windowControlsOverlay: true })
    assert.equal(f.calls.hooked, 1, 'Reinstall must reuse a hook that Windows still owns')
    f.engine.detach(f.win.id)
    f.flush()
    assert.equal(f.active.size, 0)
}
for (const method of ['registerHook', 'installCreationHook', 'listThreadWindows']) {
    const f = fixture()
    f.native[method] = () => { throw new Error('injected setup failure') }
    assert.throws(() => f.engine.install(f.win, { windowControlsOverlay: true }), /injected setup failure/)
    f.flush()
    assert.equal(f.active.size, 0, `${method} failure must release all callbacks allocated during setup`)
}
{
    const f = fixture()
    f.engine.install(f.win, { windowControlsOverlay: true })
    const second = Object.assign(new EventEmitter(), { id: 2, getNativeWindowHandle: f.win.getNativeWindowHandle })
    f.engine.install(second, { windowControlsOverlay: true })
    assert.equal(f.calls.hooked, 1, 'Windows in the same process must share the tooltip watcher')
    f.win.emit('restore')
    f.engine.detach(f.win.id)
    f.flush()
    assert.deepEqual(f.calls.events, [], 'Pending restore callbacks must stop after detaching')
    assert.equal(f.calls.unhooked, 0, 'Closing one window must preserve the watcher for other windows')
    second.emit('closed')
    f.flush()
    assert.equal(f.calls.unhooked, 1)
    assert.equal(f.calls.released, 2)
}
{
    const f = fixture({ attach: false })
    f.engine.install(f.win, { windowControlsOverlay: true })
    f.create(77n)
    assert(!f.callbacks.has(77n), 'Failed tooltip subclassing must not leave a dangling callback')
    f.engine.detach(f.win.id)
    f.flush()
    assert.equal(f.calls.released, 2)
}
for (const options of [{ sameThread: false }, { hook: false }]) {
    const f = fixture(options)
    assert.throws(() => f.engine.install(f.win, { windowControlsOverlay: true }), /UI thread|SetWindowsHookExW/)
    assert.equal(f.engine.detach(f.win.id), false, 'Failed setup must not leave an active fix')
    f.flush()
    assert.equal(f.active.size, 0)
}
console.log('[PASS] Native tooltip display filtering, minimize/restore, message forwarding and callback lifecycle')

if (process.platform === 'win32') {
    // Message-only HWNDs cannot appear on screen. Exercise the real ABI,
    // creation hook, subclass chain and WINDOWPOS write against Win32 itself.
    const koffi = require('koffi')
    const native = createNativeBindings(koffi)
    const user = koffi.load('user32.dll')
    const create = user.func('void * __stdcall CreateWindowExW(uint32_t extendedStyle, str16 className, str16 title, uint32_t style, int32_t x, int32_t y, int32_t width, int32_t height, void *parent, void *menu, void *instance, void *data)')
    const destroy = user.func('int32_t __stdcall DestroyWindow(void *hwnd)')
    const send = user.func('intptr_t __stdcall SendMessageW(void *hwnd, uint32_t message, uintptr_t wParam, void *lParam)')
    const main = create(0, 'STATIC', 'Wqc main test', 0, 0, 0, 0, 0, -3n, null, null, null)
    assert(main, 'A message-only test window must be created')
    const className = native.className
    native.className = hwnd => hwnd !== main && className(hwnd) === 'Static' ? 'MicrosoftWindowsTooltip' : className(hwnd)
    native.captionHovered = () => true
    const win = Object.assign(new EventEmitter(), {
        id: 1, webContents: new EventEmitter(),
        getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(main); return handle },
    })
    const engine = createCaptionTooltipEngine(native)
    let tooltip
    try {
        assert.equal(engine.install(win, { windowControlsOverlay: true }).installed, true)
        tooltip = create(0, 'STATIC', 'Wqc tooltip test', 0, 0, 0, 0, 0, -3n, null, null, null)
        assert(tooltip)
        const positionType = koffi.type('WqcWindowPos')
        const position = Buffer.alloc(koffi.sizeof(positionType))
        koffi.encode(position, positionType, { hwnd: tooltip, hwndInsertAfter: null, x: 0, y: 0, cx: 0, cy: 0, flags: 0x40 | 0x10 })
        send(tooltip, 0x46, 0, position)
        assert.equal(koffi.decode(position, positionType).flags, 0x80 | 0x10, 'A real subclass attached during HCBT_CREATEWND must suppress visibility before display')
        destroy(tooltip)
        tooltip = undefined
        const second = create(0, 'STATIC', 'Wqc recreated tooltip', 0, 0, 0, 0, 0, -3n, null, null, null)
        tooltip = second
        koffi.encode(position, positionType, { hwnd: second, hwndInsertAfter: null, x: 0, y: 0, cx: 0, cy: 0, flags: 0x40 })
        send(second, 0x46, 0, position)
        assert.equal(koffi.decode(position, positionType).flags, 0x80, 'A recreated native tooltip must retain display filtering')
        console.log('[PASS] Real Win32 creation hook, subclass callback and WINDOWPOS suppression (message-only windows)')
    } finally {
        if (tooltip) destroy(tooltip)
        engine.detach(win.id)
        destroy(main)
    }
    const fs = require('node:fs')
    const path = require('node:path')
    const { execFileSync } = require('node:child_process')
    fs.mkdirSync(path.join(__dirname, '../.agents'), { recursive: true })
    const parent = fs.realpathSync(path.join(__dirname, '../.agents'))
    const runtimeRoot = fs.mkdtempSync(path.join(parent, 'caption-runtime-'))
    try {
        execFileSync(process.execPath, [path.join(__dirname, 'test-caption-runtime.cjs'), runtimeRoot], { stdio: 'inherit', windowsHide: true })
    } finally {
        assert.equal(path.dirname(fs.realpathSync(runtimeRoot)), parent)
        fs.rmSync(runtimeRoot, { recursive: true, force: true })
    }
}
