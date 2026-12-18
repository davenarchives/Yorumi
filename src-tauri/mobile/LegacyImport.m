#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// A cross-origin iframe sees a partitioned IndexedDB. Open Capacitor as a
// top-level document in the persistent data store used by the previous app.
@interface YorumiLegacyImport : NSObject <WKURLSchemeHandler, WKScriptMessageHandler>
@property(nonatomic, weak) WKWebView *destination;
@property(nonatomic, strong) WKWebView *reader;
@property(nonatomic, strong) NSData *page;
@end

static char importKey;

@implementation YorumiLegacyImport
- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    if (![url.absoluteString isEqualToString:@"capacitor://localhost/legacy.html"]) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorUnsupportedURL userInfo:nil]];
        return;
    }
    [task didReceiveResponse:[[NSURLResponse alloc] initWithURL:url MIMEType:@"text/html"
        expectedContentLength:self.page.length textEncodingName:@"UTF-8"]];
    [task didReceiveData:self.page];
    [task didFinish];
}

- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    WKWebView *target = self.destination;
    if (!target || ![target.URL.scheme isEqualToString:@"tauri"] || ![target.URL.host isEqualToString:@"localhost"] ||
        !message.frameInfo.mainFrame || message.webView != self.reader ||
        ![message.body isKindOfClass:NSString.class]) return;
    // Quote the entire payload as a string so imported values are never code.
    NSData *quoted = [NSJSONSerialization dataWithJSONObject:@[message.body] options:0 error:nil];
    NSString *args = [[NSString alloc] initWithData:quoted encoding:NSUTF8StringEncoding];
    [target evaluateJavaScript:[NSString stringWithFormat:@"window.__yorumiLegacyReceive?.(%@[0])", args]
             completionHandler:nil];
}
@end

void yorumi_legacy(void *raw, int action, const unsigned char *bytes, size_t len) {
    WKWebView *target = (__bridge WKWebView *)raw;
    YorumiLegacyImport *session = objc_getAssociatedObject(target, &importKey);
    if (action == 1) {
        [session.reader evaluateJavaScript:@"window.nextRecord()" completionHandler:nil];
        return;
    }
    [session.reader.configuration.userContentController removeScriptMessageHandlerForName:@"LegacyWriter"];
    [session.reader stopLoading];
    session.reader = nil;
    objc_setAssociatedObject(target, &importKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    if (action != 0) return;

    session = [YorumiLegacyImport new];
    session.destination = target;
    session.page = [NSData dataWithBytes:bytes length:len];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.defaultDataStore;
    [config setURLSchemeHandler:session forURLScheme:@"capacitor"];
    [config.userContentController addScriptMessageHandler:session name:@"LegacyWriter"];
    session.reader = [[WKWebView alloc] initWithFrame:CGRectMake(0, 0, 1, 1) configuration:config];
    objc_setAssociatedObject(target, &importKey, session, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [session.reader loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"capacitor://localhost/legacy.html"]]];
}
