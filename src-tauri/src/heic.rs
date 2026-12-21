//! Converts HEIC photos (iPhone) to JPEG on import, because the Windows and Linux webviews cannot
//! display HEIC. Color profile and EXIF are kept; XMP is dropped. GPS is removed afterwards by strip_gps.

use jpeg_encoder::{ColorType, Encoder};

// Same quality as the HEIC conversion in the macOS backup export.
const JPEG_QUALITY: u8 = 92;
const ORIENTATION: u16 = 0x0112;
// Checked before decoding: running out of memory would close the app. Phones take up to 50 MP by default.
const MAX_PIXELS: usize = 100_000_000;

pub fn to_jpeg(data: &[u8]) -> Result<Vec<u8>, String> {
    let info = heic_decoder::probe(data).map_err(|e| e.to_string())?;
    if info.coded_width.saturating_mul(info.coded_height) > MAX_PIXELS {
        return Err("mehr als 100 Megapixel".into());
    }
    let image = heic_decoder::decode(data).map_err(|e| e.to_string())?;
    let rgb = image.to_rgb8().map_err(|e| e.to_string())?;
    let size = |n: usize| u16::try_from(n).map_err(|e| e.to_string());
    let (width, height) = (size(rgb.width)?, size(rgb.height)?);

    let mut jpeg = Vec::new();
    let mut encoder = Encoder::new(&mut jpeg, JPEG_QUALITY);
    // Metadata too large for JPEG is left out; the photo itself still imports.
    if let Some(mut exif) = image.metadata.exif {
        reset_orientation(&mut exif);
        let _ = encoder.add_exif_metadata(&exif);
    }
    if let Some(icc) = image.metadata.icc_profile {
        let _ = encoder.add_icc_profile(&icc);
    }
    encoder.encode(&rgb.data, width, height, ColorType::Rgb).map_err(|e| e.to_string())?;
    Ok(jpeg)
}

/// The decoder already turned the pixels upright, so viewers must not rotate them again.
fn reset_orientation(tiff: &mut [u8]) {
    let le = tiff.starts_with(b"II");
    let u16_at = |t: &[u8], o: usize| t.get(o..o + 2).map(|b| if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) });
    let Some(b) = tiff.get(4..8) else { return };
    let offset = [b[0], b[1], b[2], b[3]];
    let ifd0 = (if le { u32::from_le_bytes(offset) } else { u32::from_be_bytes(offset) }) as usize;
    let Some(count) = u16_at(tiff, ifd0) else { return };
    for entry in (0..count as usize).map(|i| ifd0 + 2 + i * 12) {
        if u16_at(tiff, entry) == Some(ORIENTATION) {
            if let Some(value) = tiff.get_mut(entry + 8..entry + 10) {
                value.copy_from_slice(&if le { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orientation_is_reset_in_both_byte_orders_and_bad_exif_is_left_alone() {
        for le in [true, false] {
            let n16 = |v: u16| if le { v.to_le_bytes() } else { v.to_be_bytes() };
            let n32 = |v: u32| if le { v.to_le_bytes() } else { v.to_be_bytes() };
            let tiff = |orientation: u16| {
                [if le { b"II" } else { b"MM" }.to_vec(), n16(42).to_vec(), n32(8).to_vec(), n16(1).to_vec(),
                 n16(ORIENTATION).to_vec(), n16(3).to_vec(), n32(1).to_vec(), n16(orientation).to_vec(), vec![0; 6]].concat()
            };
            let mut t = tiff(6);
            reset_orientation(&mut t);
            assert_eq!(t, tiff(1));
        }
        for bad in [&b""[..], b"II*\0\xff\xff\xff\xff", b"MM\0*\0\0\0\x08\xff\xff"] {
            let mut t = bad.to_vec();
            reset_orientation(&mut t);
            assert_eq!(t, bad);
        }
    }

    /// Damaged files may fail or decode to garbage. A panic in the decoder is caught by the commands.
    #[test]
    fn damaged_heic_never_aborts() {
        let photo = include_bytes!("testdata/rotated-gps.heic");
        for i in (0..photo.len()).step_by(3) {
            let mut damaged = photo.to_vec();
            damaged[i] ^= 0xFF;
            for data in [&photo[..i], &damaged[..]] {
                let _ = std::panic::catch_unwind(|| to_jpeg(data));
            }
        }
    }

    /// Real photos: `KM_HEIC_SAMPLES=<dir> cargo test real_heic -- --ignored` writes JPEGs to `<dir>/out/`.
    #[test]
    #[ignore]
    fn real_heic_photos() {
        let dir = std::path::PathBuf::from(std::env::var("KM_HEIC_SAMPLES").expect("KM_HEIC_SAMPLES"));
        std::fs::create_dir_all(dir.join("out")).unwrap();
        for entry in std::fs::read_dir(&dir).unwrap().flatten().filter(|e| e.path().is_file()) {
            let jpeg = crate::gps::strip_gps(&to_jpeg(&std::fs::read(entry.path()).unwrap()).unwrap());
            std::fs::write(dir.join("out").join(entry.file_name()).with_extension("jpg"), jpeg).unwrap();
        }
    }
}
