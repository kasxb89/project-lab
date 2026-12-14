import Cocoa
import WebKit
import UniformTypeIdentifiers

final class ChatDemoWebView: WKWebView {
    override func menu(for event: NSEvent) -> NSMenu? {
        nil
    }
}

final class TrafficLightView: NSView {
    private let lights: [(rect: NSRect, color: NSColor)] = [
        (NSRect(x: 13, y: 12, width: 11, height: 11), NSColor(srgbRed: 1.0, green: 0.373, blue: 0.341, alpha: 1)),
        (NSRect(x: 31, y: 12, width: 11, height: 11), NSColor(srgbRed: 0.996, green: 0.737, blue: 0.180, alpha: 1)),
        (NSRect(x: 49, y: 12, width: 11, height: 11), NSColor(srgbRed: 0.157, green: 0.784, blue: 0.251, alpha: 1)),
    ]

    override var isFlipped: Bool { true }

    private var dragStart: NSPoint?
    private var dragOrigin: NSPoint?

    override func draw(_ dirtyRect: NSRect) {
        for light in lights {
            light.color.setFill()
            NSBezierPath(ovalIn: light.rect).fill()
        }
    }

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        for (index, light) in lights.enumerated() {
            if light.rect.insetBy(dx: -4, dy: -4).contains(point) {
                switch index {
                case 0:
                    window?.performClose(nil)
                case 1:
                    window?.miniaturize(nil)
                case 2:
                    window?.zoom(nil)
                default:
                    break
                }
                return
            }
        }
        dragStart = NSEvent.mouseLocation
        dragOrigin = window?.frame.origin
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = dragStart, let origin = dragOrigin, let window else { return }
        let current = NSEvent.mouseLocation
        window.setFrameOrigin(NSPoint(
            x: origin.x + current.x - start.x,
            y: origin.y + current.y - start.y
        ))
    }

    override func mouseUp(with event: NSEvent) {
        dragStart = nil
        dragOrigin = nil
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .arrow)
    }
}

final class TitlebarDragView: NSView {
    var holes: [NSRect] = []
    private var dragStart: NSPoint?
    private var dragOrigin: NSPoint?

    override var isFlipped: Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        for hole in holes where hole.contains(local) {
            return nil
        }
        return super.hitTest(point)
    }

    override func mouseDown(with event: NSEvent) {
        dragStart = NSEvent.mouseLocation
        dragOrigin = window?.frame.origin
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = dragStart, let origin = dragOrigin, let window else { return }
        let current = NSEvent.mouseLocation
        window.setFrameOrigin(NSPoint(
            x: origin.x + current.x - start.x,
            y: origin.y + current.y - start.y
        ))
    }

    override func mouseUp(with event: NSEvent) {
        dragStart = nil
        dragOrigin = nil
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .arrow)
    }
}

final class ChatDemoWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var titlebarDragView: TitlebarDragView?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)

        let contentRect = NSRect(x: 0, y: 0, width: 840, height: 794)
        window = ChatDemoWindow(
            contentRect: contentRect,
            styleMask: [.borderless, .resizable, .miniaturizable, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "聊聊演示"
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.minSize = NSSize(width: 760, height: 600)
        window.center()
        window.setFrameAutosaveName("ChatDemoDesktopMainWindow")

        let container = NSView(frame: contentRect)
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(srgbRed: 0.118, green: 0.118, blue: 0.122, alpha: 1).cgColor
        container.layer?.cornerRadius = 10
        container.layer?.masksToBounds = true
        window.contentView = container

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "titlebarHoles")
        let nativeScript = WKUserScript(
            source: "document.documentElement.classList.add('native');",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(nativeScript)
        webView = ChatDemoWebView(frame: container.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.allowsMagnification = false
        container.addSubview(webView)

        let overlayHeight: CGFloat = 44
        let overlayWidth: CGFloat = 64
        let overlay = TrafficLightView(frame: NSRect(
            x: 0,
            y: contentRect.height - overlayHeight,
            width: overlayWidth,
            height: overlayHeight
        ))
        overlay.autoresizingMask = [.maxYMargin]
        overlay.wantsLayer = true
        overlay.layer?.backgroundColor = NSColor.clear.cgColor
        container.addSubview(overlay)

        let titlebar = TitlebarDragView(frame: NSRect(
            x: 64,
            y: contentRect.height - 40,
            width: contentRect.width - 64,
            height: 40
        ))
        titlebar.autoresizingMask = [.width, .maxYMargin]
        titlebar.wantsLayer = true
        titlebar.layer?.backgroundColor = NSColor.clear.cgColor
        container.addSubview(titlebar)
        titlebarDragView = titlebar

        guard let resourceURL = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }
        let webDir = resourceURL.appendingPathComponent("web", isDirectory: true)
        let indexURL = webDir.appendingPathComponent("index.html")
        webView.loadFileURL(indexURL, allowingReadAccessTo: webDir)

        setupMenu()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func setupMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenuItem.submenu = appMenu
        appMenu.addItem(withTitle: "关于聊聊演示", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "隐藏聊聊演示", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出聊聊演示", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let windowMenuItem = NSMenuItem()
        mainMenu.addItem(windowMenuItem)
        let windowMenu = NSMenu(title: "窗口")
        windowMenuItem.submenu = windowMenu
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.begin { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("document.documentElement.classList.add('native');")
        NSLog("ChatDemo demo page loaded")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        NSLog("ChatDemo demo navigation failed: %@", error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        NSLog("ChatDemo demo provisional navigation failed: %@", error.localizedDescription)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "titlebarHoles" else { return }
        guard let items = message.body as? [[String: Any]] else { return }
        let holes: [NSRect] = items.compactMap { item in
            guard let x = (item["x"] as? NSNumber)?.doubleValue,
                  let y = (item["y"] as? NSNumber)?.doubleValue,
                  let w = (item["w"] as? NSNumber)?.doubleValue,
                  let h = (item["h"] as? NSNumber)?.doubleValue else {
                return nil
            }
            return NSRect(x: x - 64, y: y, width: w, height: h)
        }
        titlebarDragView?.holes = holes
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
