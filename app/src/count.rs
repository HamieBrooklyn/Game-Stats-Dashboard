//! Who's playing now, in the menu bar (Mac) or drawn on the tray icon (Windows, where an icon can't have text).

use serde::Deserialize;

#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct Now {
    pub at: u64, // seconds
    pub online: Option<u64>,
    pub games: Vec<Game>,
}

#[derive(Deserialize, Clone, PartialEq, Debug)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub online: Option<u64>,
}

/// 0, 999, 1.2k, 12k, 1.2M: never more than there are
pub fn short(count: u64) -> String {
    let (unit, mark) = match count {
        0..1000 => return count.to_string(),
        1000..1_000_000 => (1000, "k"),
        _ => (1_000_000, "M"),
    };
    let (whole, tenth) = (count / unit, count % unit * 10 / unit);
    if whole < 10 && tenth > 0 {
        format!("{whole}.{tenth}{mark}")
    } else {
        format!("{whole}{mark}")
    }
}

/// 12345 -> 12,345
pub fn full(count: u64) -> String {
    let digits = count.to_string();
    let mut text = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

pub fn shown(count: Option<u64>) -> String {
    count.map_or("–".into(), full)
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
const SIDE: usize = 32;
// 3 x 5 dots, a row per number, the left dot highest
#[cfg_attr(target_os = "macos", allow(dead_code))]
const DOTS: &[(char, [u8; 5])] = &[
    ('0', [7, 5, 5, 5, 7]),
    ('1', [2, 6, 2, 2, 7]),
    ('2', [7, 1, 7, 4, 7]),
    ('3', [7, 1, 3, 1, 7]),
    ('4', [5, 5, 7, 1, 1]),
    ('5', [7, 4, 7, 1, 7]),
    ('6', [7, 4, 7, 5, 7]),
    ('7', [7, 1, 1, 2, 2]),
    ('8', [7, 5, 7, 5, 7]),
    ('9', [7, 5, 7, 1, 7]),
    ('k', [4, 5, 6, 6, 5]),
    ('M', [5, 7, 7, 5, 5]),
    ('–', [0, 0, 7, 0, 0]),
];

/// The number on a plate, 32 x 32 RGBA. At most three characters fit, so 1.2k is 1k here (the tooltip says it in full).
#[cfg_attr(target_os = "macos", allow(dead_code))] // (a Mac's menu bar has room for the number itself)
pub fn icon(count: Option<u64>) -> (Vec<u8>, u32) {
    let mut text = count.map_or("–".into(), short);
    if let Some((whole, rest)) = text.clone().split_once('.') {
        text = format!("{whole}{}", rest.trim_start_matches(|c: char| c.is_ascii_digit()));
    }
    let plate = if count.is_some() {
        [0x02, 0x83, 0x67, 255]
    } else {
        [0x6b, 0x70, 0x78, 255]
    };
    let mut pixels = vec![0u8; SIDE * SIDE * 4];
    let mut put = |x: usize, y: usize, colour: [u8; 4]| pixels[(y * SIDE + x) * 4..][..4].copy_from_slice(&colour);
    for y in 0..SIDE {
        for x in 0..SIDE {
            // Rounded corners
            let (dx, dy) = (
                6usize.saturating_sub(x.min(SIDE - 1 - x)),
                6usize.saturating_sub(y.min(SIDE - 1 - y)),
            );
            if dx * dx + dy * dy <= 38 {
                put(x, y, plate);
            }
        }
    }
    let wide = if text.chars().count() > 2 { 2 } else { 4 }; // pixels per dot across
    let gap = [4, 4, 4, 3, 2][text.chars().count().min(4)];
    let tall = 4;
    let width = text.chars().count() * (3 * wide + gap) - gap;
    let (mut left, top) = ((SIDE - width) / 2, (SIDE - 5 * tall) / 2);
    for letter in text.chars() {
        let rows = DOTS.iter().find(|(known, _)| *known == letter).map_or([0; 5], |(_, rows)| *rows);
        for (row, bits) in rows.iter().enumerate() {
            for column in (0..3).filter(|column| bits & (4 >> column) != 0) {
                for (x, y) in (0..wide).flat_map(|x| (0..tall).map(move |y| (x, y))) {
                    put(left + column * wide + x, top + row * tall + y, [255; 4]);
                }
            }
        }
        left += 3 * wide + gap;
    }
    (pixels, SIDE as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_are_short_in_the_bar_and_whole_in_the_menu() {
        let shorts = [
            (0, "0"),
            (999, "999"),
            (1000, "1k"),
            (1049, "1k"),
            (1250, "1.2k"),
            (9999, "9.9k"),
            (12_345, "12k"),
            (999_999, "999k"),
            (1_250_000, "1.2M"),
        ];
        for (count, text) in shorts {
            assert_eq!(short(count), text, "{count}");
        }
        assert_eq!([full(7), full(1234), full(1_234_567)], ["7", "1,234", "1,234,567"]);
        assert_eq!(shown(None), "–");
    }

    #[test]
    fn every_number_fits_on_the_icon() {
        for count in [
            None,
            Some(0),
            Some(8),
            Some(88),
            Some(888),
            Some(1250),
            Some(88_000),
            Some(888_000),
            Some(1_250_000),
        ] {
            let (pixels, side) = icon(count);
            assert_eq!(pixels.len(), (side * side * 4) as usize);
            assert!(pixels.chunks(4).any(|pixel| pixel == [255; 4]), "{count:?} is drawn");
        }
    }
}
