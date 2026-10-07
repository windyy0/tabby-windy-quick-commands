export const windowControlsRestoredEvent = 'windy-caption-window-restored'

export interface WindowControlsOverlayLike {
    visible: boolean
    getTitlebarAreaRect: () => Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>
    addEventListener: (type: 'geometrychange', listener: () => void) => void
    removeEventListener: (type: 'geometrychange', listener: () => void) => void
}

export interface WindowControlsExclusion {
    width: number
    height: number
}

// Minimize/restore can temporarily expose an empty or stale WCO rectangle.
// Keep the last usable exclusion until Chromium supplies the restored layout.
export class WindowControlsGeometry {
    private lastValid: WindowControlsExclusion | null = null

    read (overlay: WindowControlsOverlayLike, viewportWidth: number, fullscreen: boolean): WindowControlsExclusion | null {
        if (fullscreen) return { width: 0, height: 0 }
        if (!overlay.visible || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return this.lastValid
        const rect = overlay.getTitlebarAreaRect()
        const right = rect.x + rect.width
        const bottom = rect.y + rect.height
        const width = viewportWidth - right
        if (![rect.x, rect.y, rect.width, rect.height, right, bottom, width].every(Number.isFinite) ||
            rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
            width <= 0 || width > viewportWidth || bottom <= 0) {
            return this.lastValid
        }
        this.lastValid = { width, height: bottom }
        return this.lastValid
    }
}

// A focus/restore event may precede the compositor's geometry update. Check
// once now and again after it has had time to publish the restored rectangle.
export function createWindowControlsRefresh (
    sync: () => void,
    schedule: (callback: () => void, delay: number) => number,
    cancel: (id: number) => void,
): () => void {
    let pending: number[] = []
    return () => {
        pending.forEach(cancel)
        pending = []
        sync()
        pending = [0, 80, 250].map(delay => schedule(sync, delay))
    }
}
