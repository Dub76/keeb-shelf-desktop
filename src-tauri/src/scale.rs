//! Scales large photos down on import to the size the macOS app uses, so collections and backups stay small.

use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader};
use std::io::Cursor;

const MAX_WIDTH: u32 = 1920;
const MAX_HEIGHT: u32 = 1080;
const JPEG_QUALITY: u8 = 90;
// Checked before decoding, as in heic.rs.
const MAX_PIXELS: u64 = 100_000_000;

/// The smaller photo (PNG stays PNG, others become JPEG), or None to keep the original: small enough, a GIF
/// (may be animated), or not readable here. Location and other EXIF data are not copied.
pub fn shrink(data: &[u8]) -> Option<Vec<u8>> {
    let reader = ImageReader::new(Cursor::new(data)).with_guessed_format().ok()?;
    let format = reader.format()?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) {
        return None;
    }
    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let turned = matches!(orientation, Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH);
    let (shown_width, shown_height) = if turned { (height, width) } else { (width, height) };
    if (shown_width <= MAX_WIDTH && shown_height <= MAX_HEIGHT) || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    // Without the color profile, photos in Display P3 (iPhone) would look pale.
    let profile = decoder.icc_profile().ok().flatten();
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    let image = image.resize(MAX_WIDTH, MAX_HEIGHT, FilterType::CatmullRom);
    let mut out = Vec::new();
    if format == ImageFormat::Png {
        let mut encoder = PngEncoder::new(&mut out);
        if let Some(profile) = profile {
            let _ = encoder.set_icc_profile(profile);
        }
        image.write_with_encoder(encoder).ok()?;
    } else {
        let mut encoder = jpeg_encoder::Encoder::new(&mut out, JPEG_QUALITY);
        if let Some(profile) = profile {
            let _ = encoder.add_icc_profile(&profile);
        }
        let rgb = image.to_rgb8();
        encoder.encode(&rgb, rgb.width() as u16, rgb.height() as u16, jpeg_encoder::ColorType::Rgb).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, Rgba, RgbaImage};

    /// Left half red, right half blue.
    fn sample(width: u32, height: u32) -> DynamicImage {
        RgbaImage::from_fn(width, height, |x, _| if x < width / 2 { Rgba([255, 0, 0, 255]) } else { Rgba([0, 0, 255, 255]) }).into()
    }
    fn encoded(image: &DynamicImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }
    fn jpeg(width: u32, height: u32, orientation: Option<u8>, profile: Option<&[u8]>) -> Vec<u8> {
        let rgb = sample(width, height).to_rgb8();
        let mut out = Vec::new();
        let mut e = jpeg_encoder::Encoder::new(&mut out, 90);
        if let Some(o) = orientation {
            e.add_exif_metadata(&[b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".as_slice(), &[o, 0, 0, 0, 0, 0, 0, 0]].concat()).unwrap();
        }
        if let Some(p) = profile {
            e.add_icc_profile(p).unwrap();
        }
        e.encode(&rgb, width as u16, height as u16, jpeg_encoder::ColorType::Rgb).unwrap();
        out
    }

    #[test]
    fn large_photos_fit_the_limits_and_keep_their_format() {
        let png = shrink(&encoded(&sample(2400, 1200), ImageFormat::Png)).unwrap();
        assert_eq!(image::guess_format(&png).unwrap(), ImageFormat::Png);
        assert_eq!(image::load_from_memory(&png).unwrap().dimensions(), (1920, 960));
        let webp = shrink(&encoded(&sample(1200, 2160), ImageFormat::WebP)).unwrap();
        assert_eq!(image::guess_format(&webp).unwrap(), ImageFormat::Jpeg);
        assert_eq!(image::load_from_memory(&webp).unwrap().dimensions(), (600, 1080));
    }

    #[test]
    fn turned_photos_come_out_upright_with_their_color_profile() {
        let small = shrink(&jpeg(2400, 1200, Some(6), Some(b"profile"))).unwrap();
        let image = image::load_from_memory(&small).unwrap();
        assert_eq!(image.dimensions(), (540, 1080));
        assert!(image.get_pixel(270, 20)[0] > 200, "the left edge is now on top");
        assert!(image.get_pixel(270, 1060)[2] > 200);
        let mut decoder = ImageReader::new(Cursor::new(&small)).with_guessed_format().unwrap().into_decoder().unwrap();
        assert_eq!(decoder.icc_profile().unwrap().as_deref(), Some(&b"profile"[..]));
        assert_eq!(decoder.orientation().unwrap(), Orientation::NoTransforms);
    }

    #[test]
    fn everything_else_stays_as_it_is() {
        assert!(shrink(&jpeg(1920, 1080, None, None)).is_none());
        assert!(shrink(&jpeg(1080, 1920, Some(6), None)).is_none(), "1920 x 1080 when shown");
        assert!(shrink(b"GIF89a").is_none());
        assert!(shrink(&[0xFF, 0xD8, 0xFF, 0xE0]).is_none());
    }
}
