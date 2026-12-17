#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>

// UserNotifications keeps its delegate weakly. Keep it alive until process exit.
@interface RepoSwellEvents : NSObject <UNUserNotificationCenterDelegate>
@property (nonatomic, assign) void (*openInbox)(void);
@end
@implementation RepoSwellEvents
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    completion(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
               UNNotificationPresentationOptionSound);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
 didReceiveNotificationResponse:(UNNotificationResponse *)response
          withCompletionHandler:(void (^)(void))completion {
    if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        dispatch_async(dispatch_get_main_queue(), ^{ self.openInbox(); });
    }
    completion();
}
@end
static RepoSwellEvents *listener;
void rs_install(void (*openInbox)(void)) {
    if (![NSBundle.mainBundle.bundlePath.pathExtension isEqualToString:@"app"]) return;
    listener = [RepoSwellEvents new];
    listener.openInbox = openInbox;
    UNUserNotificationCenter.currentNotificationCenter.delegate = listener;
}
// All requests finish once, asynchronously. No permission prompt during setup or a poll.
typedef void (*Reply)(void *, int);
void rs_permission(bool ask, void *context, Reply done) {
    @autoreleasepool {
        if (!listener) { done(context, -1); return; }
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        if (ask) {
            [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
                completionHandler:^(BOOL granted, NSError *error) {
                    done(context, error ? -1 : granted ? 2 : 1);
                }];
        } else {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusNotDetermined: done(context, 0); break;
                    case UNAuthorizationStatusDenied: done(context, 1); break;
                    case UNAuthorizationStatusAuthorized:
                    case UNAuthorizationStatusProvisional: done(context, 2); break;
                    default: done(context, -1);
                }
            }];
        }
    }
}
void rs_deliver(const char *title, const char *body, bool sound, void *context, Reply done) {
    @autoreleasepool {
        if (!listener) { done(context, -1); return; }
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = [NSString stringWithUTF8String:title];
        content.body = [NSString stringWithUTF8String:body];
        if (sound) content.sound = UNNotificationSound.defaultSound;
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString
            content:content trigger:nil];
        [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request
            withCompletionHandler:^(NSError *error) { done(context, error ? -1 : 0); }];
    }
}
