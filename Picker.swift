// Built with the RexWeb fork's Core.swift for Rex window discovery and
// placement. A picker has no terminal block or saved browser tabs.
import AppKit
import WebKit

private struct Command: Decodable {
    var load: URL?
    var show: Int?
    var hide: Int?
    var block: String?
    var history: [String: String]?
    var left, top, width, height: Double?
}

// Keep Rex active while the picker takes keys, like a search panel.
private final class PickerWindow: NSPanel {
    override var canBecomeKey: Bool { true }
}

@main
final class Picker: NSObject, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private let window = PickerWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 640),
                                      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    private let web: WKWebView
    private let page: URL
    private let geometry: Command
    private var current: Int?
    private var ready = false
    private var positioned = false

    private init(url: URL, geometry: Command) {
        page = url
        self.geometry = geometry
        let options = WKWebViewConfiguration()
        options.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: window.frame, configuration: options)
        super.init()
        window.delegate = self
        window.hidesOnDeactivate = false
        window.becomesKeyOnlyIfNeeded = false
        window.level = .floating
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        window.isOpaque = false
        window.backgroundColor = .clear
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]
        window.contentView = web
        web.wantsLayer = true
        web.layer?.cornerRadius = 10
        web.layer?.masksToBounds = true
        web.underPageBackgroundColor = NSColor(srgbRed: 11/255, green: 46/255, blue: 26/255, alpha: 1)
        web.navigationDelegate = self
        web.configuration.userContentController.add(self, name: "picker")
        web.load(URLRequest(url: url))
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            if !self.ready { exit(1) }
        }
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
               event.charactersIgnoringModifiers == "w" {
                self?.hide()
                return nil
            }
            return event
        }
    }

    private func report(_ line: String) {
        print(line)
        fflush(stdout)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, !ready else { return }
        guard message.body as? String == "ready" else { exit(1) }
        // Pay the first WindowServer registration and layout costs here.
        // Never activate or intercept mouse/keyboard input during startup.
        positioned = position()
        window.ignoresMouseEvents = true
        window.alphaValue = 0
        window.orderBack(nil)
        window.orderOut(nil)
        window.alphaValue = 1
        window.ignoresMouseEvents = false
        ready = true
        report("ready")
    }

    // Only the initial document is allowed. There is no address bar, opener,
    // script bridge for commands, or shared browser history in the picker.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let initial = !ready && navigationAction.request.url == page && navigationAction.targetFrame?.isMainFrame == true
        decisionHandler(initial ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        exit(1)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { exit(1) }

    private func position() -> Bool {
        guard let left = geometry.left, let top = geometry.top,
              let width = geometry.width, let height = geometry.height,
              let rex = Tracker.rexWindows().rex.first, let screen = NSScreen.screens.first else { return false }
        let insets = RexChrome.read()
        let available = max(1, rex.bounds.width - insets.floatLeft - insets.floatRight)
        let w = min(0.95, width > 1 ? width / available : width)
        let fraction = CGRect(x: max(0, min(left, 1 - w)), y: top, width: w, height: height)
        let rect = Tracker.body(fraction, floating: true, in: rex.bounds, insets).body
        let frame = NSRect(x: rect.minX, y: screen.frame.maxY - rect.maxY,
                           width: rect.width, height: rect.height).integral
        guard frame.width > 20, frame.height > 20 else { return false }
        if window.frame != frame { window.setFrame(frame, display: true) }
        return true
    }

    private func show(_ cmd: Command, _ id: Int) {
        guard ready, let block = cmd.block, positioned || position() else {
            report("failed \(id)")
            return
        }
        current = id
        // A fresh WindowServer enumeration can take several frames. Reveal
        // the warm backing store immediately, then reconcile the placement.
        window.orderFrontRegardless()
        report("ordered \(id)")
        let args: [String: Any] = ["id": id, "block": block, "history": cmd.history ?? [:]]
        web.callAsyncJavaScript("window.tabjumpShow(id, block, history)", arguments: args,
                                in: nil, in: .page) { result in
            if case .failure = result, self.current == id {
                self.report("failed \(id)")
                self.hide()
            }
        }
        // Acquiring key status can take a display interval. Let WebKit
        // refresh in parallel with that wait.
        window.makeKey()
        window.makeFirstResponder(web)
        report("focused \(id)")
        DispatchQueue.main.async {
            guard self.current == id else { return }
            self.positioned = self.position()
            if !self.positioned {
                self.report("failed \(id)")
                self.hide()
            }
        }
    }

    private func hide() {
        guard let id = current else { return }
        current = nil
        window.orderOut(nil)
        web.evaluateJavaScript("window.tabjumpHide()", completionHandler: nil)
        report("hidden \(id)")
    }

    func windowDidResignKey(_ notification: Notification) { hide() }

    static func main() {
        let decoder = JSONDecoder()
        guard let first = readLine(), let command = try? decoder.decode(Command.self, from: Data(first.utf8)),
              let url = command.load, url.scheme == "http", url.host == "127.0.0.1" else { exit(1) }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let picker = Picker(url: url, geometry: command)
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() {
                guard let cmd = try? decoder.decode(Command.self, from: Data(line.utf8)) else { continue }
                DispatchQueue.main.async {
                    if let id = cmd.show { picker.show(cmd, id) }
                    if let id = cmd.hide, picker.current == id { picker.hide() }
                }
            }
            exit(0)
        }
        app.run()
    }
}
