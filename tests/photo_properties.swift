// Use Apple's built-in metadata reader on files downloaded through the UI.
// This script runs in macOS CI only. The application has no Swift dependency.
import Foundation
import ImageIO

func check(_ condition: Bool, _ message: String) {
    if !condition { fatalError("ImageIO: " + message) }
}
let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
for name in ["default", "geotagged", "public"] {
    let path = folder.appendingPathComponent(name + ".jpg")
    guard let image = CGImageSourceCreateWithURL(path as CFURL, nil),
          let info = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [String: Any],
          let tiff = info[kCGImagePropertyTIFFDictionary as String] as? [String: Any],
          let exif = info[kCGImagePropertyExifDictionary as String] as? [String: Any] else {
        fatalError("Missing metadata in " + name)
    }
    check(info[kCGImagePropertyPixelWidth as String] as? Int == 320, "width")
    check(info[kCGImagePropertyPixelHeight as String] as? Int == 480, "height")
    check(info[kCGImagePropertyOrientation as String] as? Int == 1, "orientation")
    check(tiff[kCGImagePropertyTIFFModel as String] as? String == "PENTAX K-3 Mark III Monochrome", "model")
    check(exif[kCGImagePropertyExifLensModel as String] as? String == "smc PENTAX-FA 77mm F1.8 Limited", "lens")
    check(exif[kCGImagePropertyExifFocalLength as String] as? Double == 77, "focal length")
    check((exif[kCGImagePropertyExifISOSpeedRatings as String] as? [Int])?.first == 320, "ISO")
    let clock = "2026:12:19 14:55:" + (name == "default" ? "38" : "01")
    check(exif[kCGImagePropertyExifDateTimeOriginal as String] as? String == clock, "time")
    let gps = info[kCGImagePropertyGPSDictionary as String] as? [String: Any]
    if name == "geotagged" {
        check(gps?[kCGImagePropertyGPSLatitude as String] as? Double == 50.25, "latitude")
        check(gps?[kCGImagePropertyGPSLongitude as String] as? Double == 7.5, "longitude")
        check(gps?[kCGImagePropertyGPSLongitudeRef as String] as? String == "W", "longitude reference")
    } else {
        check(gps == nil, "unexpected location in " + name)
    }
    print("PASS Apple ImageIO \(name).jpg, 320x480 upright, camera, lens, 77 mm, ISO 320, \(clock), GPS = \(gps != nil)")
}
