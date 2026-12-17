#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

// Core Text + Quartz, independent of the visible webview, display scale and theme.
static NSColor *ink(unsigned int hex) {
    return [NSColor colorWithSRGBRed:((hex >> 16) & 255) / 255.0
                               green:((hex >> 8) & 255) / 255.0
                                blue:(hex & 255) / 255.0
                               alpha:1];
}
static NSAttributedString *styled(NSString *kind, NSString *text) {
    CGFloat size = 11.5, before = 0, after = 7;
    unsigned int color = 0x283445;
    NSFontWeight weight = NSFontWeightRegular;
    BOOL code = [kind isEqualToString:@"code"];
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    if ([kind isEqualToString:@"title"]) {
        size = 22;
        weight = NSFontWeightBold;
        color = 0x13203a;
    }
    if ([kind isEqualToString:@"heading"]) {
        size = 14;
        weight = NSFontWeightSemibold;
        color = 0x1951a0;
        before = 10;
    }
    if ([kind isEqualToString:@"lead"]) {
        size = 16;
        weight = NSFontWeightSemibold;
        color = 0x16233d;
    }
    if ([kind isEqualToString:@"label"]) {
        weight = NSFontWeightSemibold;
        before = 4;
        after = 4;
    }
    if ([kind isEqualToString:@"meta"]) {
        color = 0x52637c;
        size = 10;
    }
    if ([kind isEqualToString:@"quote"]) {
        color = 0x455a74;
        para.headIndent = para.firstLineHeadIndent = 12;
        size = 10.5;
    }
    if (code) {
        size = 10;
        after = 4;
    }
    para.lineSpacing = 3.5;
    para.paragraphSpacingBefore = before;
    para.paragraphSpacing = after;
    NSFont *font = code ? [NSFont monospacedSystemFontOfSize:size weight:weight]
                        : [NSFont systemFontOfSize:size weight:weight];
    return [[NSAttributedString alloc] initWithString:text
                                           attributes:@{
                                               NSFontAttributeName : font,
                                               NSForegroundColorAttributeName : ink(color),
                                               NSParagraphStyleAttributeName : para
                                           }];
}
static void line(CGContextRef ctx, NSString *s, CGFloat x, CGFloat y) {
    CTLineRef l = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)styled(@"meta", s));
    CGContextSetTextPosition(ctx, x, y);
    CTLineDraw(l, ctx);
    CFRelease(l);
}
static NSData *renderReport(NSDictionary *report) {
    NSMutableAttributedString *text = [[NSMutableAttributedString alloc] init];
    for (NSArray *block in report[@"blocks"]) {
        [text appendAttributedString:styled(block[0], [block[1] stringByAppendingString:@"\n"])];
    }
    CGRect page = CGRectMake(0, 0, 595, 842);
    NSMutableData *out = [NSMutableData data];
    CGDataConsumerRef sink = CGDataConsumerCreateWithCFData((__bridge CFMutableDataRef)out);
    NSDictionary *meta = @{
        (__bridge NSString *)kCGPDFContextTitle : report[@"name"],
        (__bridge NSString *)kCGPDFContextCreator : @"RepoSwell"
    };
    CGContextRef ctx = CGPDFContextCreate(sink, &page, (__bridge CFDictionaryRef)meta);
    CGDataConsumerRelease(sink);
    if (!ctx)
        return nil;
    CTFramesetterRef setter =
        CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)text);
    CGPathRef path = CGPathCreateWithRect(CGRectMake(47, 55, 501, 719), NULL);
    CFIndex offset = 0;
    int number = 0;
    while (offset < (CFIndex)text.length && number < 500)
        @autoreleasepool {
            CTFrameRef frame = CTFramesetterCreateFrame(setter, CFRangeMake(offset, 0), path, NULL);
            CFIndex count = CTFrameGetVisibleStringRange(frame).length;
            if (!count) {
                CFRelease(frame);
                break;
            }
            CGPDFContextBeginPage(ctx, NULL);
            CGContextSetTextMatrix(ctx, CGAffineTransformIdentity);
            line(ctx, [NSString stringWithFormat:@"RepoSwell     /     %@", report[@"pane"]], 47,
                 803);
            CGContextSetRGBFillColor(ctx, 0.8, 0.84, 0.89, 1);
            CGContextFillRect(ctx, CGRectMake(47, 790, 501, 0.65));
            CTFrameDraw(frame, ctx);
            line(ctx, [NSString stringWithFormat:@"%d", ++number], 522, 28);
            CGPDFContextEndPage(ctx);
            CFRelease(frame);
            offset += count;
        }
    CGPathRelease(path);
    CFRelease(setter);
    CGPDFContextClose(ctx);
    CGContextRelease(ctx);
    return offset == (CFIndex)text.length ? out : nil;
}
void ga_export(void *window, const unsigned char *bytes, size_t length, void *context,
               void (*done)(void *, int)) {
    NSWindow *parent = (__bridge NSWindow *)window;
    if (!parent || parent.attachedSheet) {
        done(context, -2);
        return;
    }
    NSData *data = [NSData dataWithBytes:bytes length:length];
    NSDictionary *report = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (!report) {
        done(context, -1);
        return;
    }
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.allowedContentTypes = @[ UTTypePDF ];
    panel.canCreateDirectories = YES;
    panel.prompt = @"导出";
    panel.nameFieldStringValue = [NSString
        stringWithFormat:@"%@ - %@.pdf", [report[@"name"] lastPathComponent], report[@"pane"]];
    [panel beginSheetModalForWindow:parent
                  completionHandler:^(NSModalResponse result) {
                      if (result != NSModalResponseOK) {
                          done(context, 0);
                          return;
                      }
                      NSURL *target = panel.URL;
                      dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                          @autoreleasepool {
                              NSData *pdf = renderReport(report);
                              BOOL saved = pdf && target &&
                                           [pdf writeToURL:target
                                                   options:NSDataWritingAtomic
                                                     error:NULL];
                              done(context, saved ? 1 : -1);
                          }
                      });
                  }];
}
