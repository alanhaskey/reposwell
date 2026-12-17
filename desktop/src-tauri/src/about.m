#import <AppKit/AppKit.h>

void rs_show_about(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        // AppKit reads CFBundleShortVersionString from the signed bundle. Do not
        // show CFBundleVersion as a second, identical number in parentheses.
        [NSApp orderFrontStandardAboutPanelWithOptions:@{
            NSAboutPanelOptionApplicationName: @"RepoSwell · 仓潮",
            NSAboutPanelOptionVersion: @""
        }];
    });
}
