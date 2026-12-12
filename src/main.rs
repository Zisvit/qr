use anyhow::{anyhow, Context, Result};
use clap::{Parser, ValueEnum};
use qrcode::{EcLevel, QrCode, Version};
use serde::Deserialize;
use std::fs;
use std::io::{self, IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::Command;

#[derive(Clone, Debug, ValueEnum)]
enum Ec { L, M, Q, H }
#[derive(Clone, Debug, ValueEnum)]
enum OutType { Terminal, Png, Svg, Txt }

#[derive(Parser, Debug)]
#[command(name="qr", version, about="Terminal QR code generator/decoder (Rust)")]
struct Args {
    /// Text to encode (or read stdin / --from-file)
    text: Vec<String>,
    /// Error correction level
    #[arg(short='e', long="ec", value_enum, default_value_t=Ec::M)]
    ec: Ec,
    /// QR version (1..40). Auto if omitted.
    #[arg(short='v', long="qr-version")]
    qr_version: Option<i16>,
    /// Module scale for PNG/SVG
    #[arg(short='s', long="scale", default_value_t=8)]
    scale: u32,
    /// Quiet zone margin
    #[arg(long="margin", default_value_t=4)]
    margin: u32,
    /// Output type
    #[arg(short='t', long="type", value_enum, default_value_t=OutType::Terminal)]
    out_type: OutType,
    /// Output file
    #[arg(short='o', long="output")]
    output: Option<PathBuf>,
    /// Compact terminal output (half blocks)
    #[arg(long)]
    compact: bool,
    /// Disable ANSI colors
    #[arg(long="no-color")]
    no_color: bool,
    /// Invert colors
    #[arg(long)]
    invert: bool,
    /// Dark color (#RRGGBB)
    #[arg(long)]
    dark: Option<String>,
    /// Light color (#RRGGBB)
    #[arg(long)]
    light: Option<String>,
    /// Style preset name
    #[arg(long)]
    style: Option<String>,
    /// List available styles
    #[arg(long="list-styles")]
    list_styles: bool,
    /// Interactive style picker
    #[arg(long="styles")]
    styles: bool,
    /// Show QR info
    #[arg(long)]
    info: bool,
    /// Decode QR from image file (uses zbarimg)
    #[arg(long)]
    decode: Option<PathBuf>,
    /// Scan QR from camera (ffmpeg + zbarimg)
    #[arg(long)]
    scan: bool,
    /// Camera device
    #[arg(long, default_value="/dev/video0")]
    device: String,
    /// Scan timeout seconds
    #[arg(long="scan-timeout", default_value_t=10)]
    scan_timeout: u64,
    /// Read lines from file (one QR per non-empty line)
    #[arg(long="from-file")]
    from_file: Option<PathBuf>,
    /// Ignore ~/.qrrc config
    #[arg(long="no-config")]
    no_config: bool,
    /// Encoding mode hint (accepted for compatibility: auto/numeric/alphanumeric/byte/kanji)
    #[arg(long, default_value="auto")]
    mode: String,
    /// ECI code (accepted for compatibility; reported in info)
    #[arg(long)]
    eci: Option<u32>,
    /// Mask 0..7 (accepted for compatibility; qrcode crate auto-selects mask)
    #[arg(long)]
    mask: Option<u8>,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct FileConfig {
    ec: Option<String>,
    scale: Option<u32>,
    margin: Option<u32>,
    style: Option<String>,
    compact: Option<bool>,
    no_color: Option<bool>,
}

#[derive(Clone)]
struct Style { name: &'static str, dark: &'static str, light: &'static str }
fn styles() -> Vec<Style> { vec![
    Style{name:"classic", dark:"#000000", light:"#ffffff"},
    Style{name:"inverse", dark:"#ffffff", light:"#000000"},
    Style{name:"ocean", dark:"#0b3d91", light:"#e6f2ff"},
    Style{name:"forest", dark:"#1f5d2a", light:"#eef8ef"},
    Style{name:"amber", dark:"#7a3d00", light:"#fff8e6"},
    Style{name:"ruby", dark:"#8b1e3f", light:"#fff0f3"},
    Style{name:"mono-blue", dark:"#0033cc", light:"#ffffff"},
    Style{name:"mono-green", dark:"#006400", light:"#ffffff"},
    Style{name:"slate", dark:"#2f4f4f", light:"#f5f5f5"},
    Style{name:"grape", dark:"#4b2e83", light:"#f7f2ff"},
    Style{name:"sand", dark:"#5c4033", light:"#fbf5ea"},
    Style{name:"mint", dark:"#0b6e4f", light:"#ecfff8"},
    Style{name:"neon", dark:"#00ff66", light:"#001100"},
    Style{name:"contrast", dark:"#111111", light:"#f2f2f2"},
    Style{name:"paper", dark:"#222222", light:"#fffdf7"},
]}

fn hex_to_rgb(s: &str) -> Result<(u8,u8,u8)> {
    let t = s.trim().trim_start_matches('#');
    if t.len() != 6 { return Err(anyhow!("invalid color: {s}")); }
    let v = u32::from_str_radix(t,16).map_err(|_| anyhow!("invalid color: {s}"))?;
    Ok(((v>>16) as u8, ((v>>8)&0xff) as u8, (v&0xff) as u8))
}
fn ansi_fg(rgb:(u8,u8,u8)) -> String { format!("\x1b[38;2;{};{};{}m", rgb.0,rgb.1,rgb.2) }
fn ansi_bg(rgb:(u8,u8,u8)) -> String { format!("\x1b[48;2;{};{};{}m", rgb.0,rgb.1,rgb.2) }

fn load_config() -> FileConfig {
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    let p = match home { Some(h)=>h.join(".qrrc"), None=>return FileConfig::default() };
    let s = match fs::read_to_string(p) { Ok(s)=>s, Err(_)=>return FileConfig::default() };
    serde_json::from_str(&s).unwrap_or_default()
}

fn pick_style(name: Option<&str>, dark: Option<String>, light: Option<String>, invert: bool) -> (String,String) {
    let mut d = "#000000".to_string();
    let mut l = "#ffffff".to_string();
    if let Some(n) = name {
        if let Some(s) = styles().into_iter().find(|s| s.name.eq_ignore_ascii_case(n)) {
            d = s.dark.into(); l = s.light.into();
        } else {
            eprintln!("warning: unknown style '{n}', using classic");
        }
    }
    if let Some(v) = dark { d = v; }
    if let Some(v) = light { l = v; }
    if invert { std::mem::swap(&mut d, &mut l); }
    (d,l)
}

fn build_qr(text: &str, ec: &Ec, version: Option<i16>) -> Result<QrCode> {
    let e = match ec { Ec::L=>EcLevel::L, Ec::M=>EcLevel::M, Ec::Q=>EcLevel::Q, Ec::H=>EcLevel::H };
    let code = if let Some(v) = version {
        if !(1..=40).contains(&v) { return Err(anyhow!("version must be 1..40")); }
        QrCode::with_version(text.as_bytes(), Version::Normal(v as i16), e)
            .context("failed to encode QR with fixed version")?
    } else {
        QrCode::with_error_correction_level(text.as_bytes(), e).context("failed to encode QR")?
    };
    Ok(code)
}

fn qr_matrix(code: &QrCode, margin: u32) -> Vec<Vec<bool>> {
    let w = code.width();
    let total = w + (margin as usize)*2;
    let mut m = vec![vec![false; total]; total];
    for y in 0..w {
        for x in 0..w {
            let dark = code[(x,y)] == qrcode::Color::Dark;
            m[y + margin as usize][x + margin as usize] = dark;
        }
    }
    m
}

fn render_terminal(matrix: &[Vec<bool>], compact: bool, no_color: bool, dark:&str, light:&str) -> Result<String> {
    let (dr,dg,db) = hex_to_rgb(dark)?; let (lr,lg,lb)=hex_to_rgb(light)?;
    let use_color = !no_color && io::stdout().is_terminal();
    let mut out = String::new();
    if compact {
        let rows = matrix.len();
        let cols = matrix[0].len();
        let mut y=0usize;
        while y < rows {
            for x in 0..cols {
                let top = matrix[y][x];
                let bot = if y+1 < rows { matrix[y+1][x] } else { false };
                let ch = match (top, bot) { (true,true)=>'█', (true,false)=>'▀', (false,true)=>'▄', (false,false)=>' ' };
                if use_color {
                    // top pixel -> fg, bottom -> bg
                    let fg = if top {(dr,dg,db)} else {(lr,lg,lb)};
                    let bgc = if bot {(dr,dg,db)} else {(lr,lg,lb)};
                    out.push_str(&ansi_fg(fg)); out.push_str(&ansi_bg(bgc)); out.push(ch); out.push_str("\x1b[0m");
                } else { out.push(ch); }
            }
            out.push('\n');
            y+=2;
        }
    } else {
        for row in matrix {
            for &cell in row {
                if use_color {
                    let c = if cell {(dr,dg,db)} else {(lr,lg,lb)};
                    out.push_str(&ansi_bg(c)); out.push_str("  "); out.push_str("\x1b[0m");
                } else {
                    out.push_str(if cell {"██"} else {"  "});
                }
            }
            out.push('\n');
        }
    }
    Ok(out)
}

fn render_txt(matrix:&[Vec<bool>]) -> String {
    let mut s=String::new();
    for row in matrix { for &c in row { s.push_str(if c {"##"} else {"  "}); } s.push('\n'); }
    s
}

fn render_svg(matrix:&[Vec<bool>], scale:u32, dark:&str, light:&str) -> String {
    let n = matrix.len() as u32;
    let size = n*scale;
    let mut rects = String::new();
    for (y,row) in matrix.iter().enumerate() {
        for (x,&cell) in row.iter().enumerate() {
            if cell {
                rects.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"{}\"/>", x as u32*scale, y as u32*scale, scale, scale, dark));
            }
        }
    }
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{size}\" height=\"{size}\" viewBox=\"0 0 {size} {size}\"><rect width=\"100%\" height=\"100%\" fill=\"{light}\"/>{rects}</svg>\n")
}

fn render_png(matrix:&[Vec<bool>], scale:u32, dark:&str, light:&str, out:&PathBuf) -> Result<()> {
    let (dr,dg,db)=hex_to_rgb(dark)?; let (lr,lg,lb)=hex_to_rgb(light)?;
    let n = matrix.len() as u32;
    let size = n*scale;
    let mut img = image::RgbImage::from_pixel(size, size, image::Rgb([lr,lg,lb]));
    for (y,row) in matrix.iter().enumerate() {
        for (x,&cell) in row.iter().enumerate() {
            if cell {
                for dy in 0..scale { for dx in 0..scale {
                    img.put_pixel(x as u32*scale+dx, y as u32*scale+dy, image::Rgb([dr,dg,db]));
                }}
            }
        }
    }
    img.save(out).with_context(|| format!("failed to save PNG {}", out.display()))?;
    Ok(())
}

fn info_line(code:&QrCode, text:&str, args:&Args) -> String {
    format!("version={} width={} ec={:?} mode_hint={} eci={} mask={} len={} chars", format!("{:?}", code.version()), code.width(), args.ec, args.mode, args.eci.map(|v|v.to_string()).unwrap_or_else(||"auto".into()), args.mask.map(|v|v.to_string()).unwrap_or_else(||"auto".into()), text.chars().count())
}

fn decode_image(path:&PathBuf) -> Result<String> {
    let out = Command::new("zbarimg").args(["--quiet","--raw"]).arg(path).output().context("failed to run zbarimg")?;
    if !out.status.success() && out.stdout.is_empty() {
        return Err(anyhow!("zbarimg failed (is it installed?)"));
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { Err(anyhow!("no QR code found")) } else { Ok(s) }
}

fn scan_camera(device:&str, timeout:u64) -> Result<String> {
    let tmp = std::env::temp_dir().join("qr-scan-frame.png");
    let status = Command::new("ffmpeg").args(["-y","-loglevel","error","-f","v4l2","-i",device,"-frames:v","1"]) .arg(&tmp).status().context("failed to run ffmpeg")?;
    if !status.success() { return Err(anyhow!("ffmpeg capture failed (device {device})")); }
    let _ = timeout; // ffmpeg grabs single frame; timeout reserved
    decode_image(&tmp)
}

fn read_inputs(args:&Args) -> Result<Vec<String>> {
    if let Some(p) = &args.from_file {
        let s = fs::read_to_string(p).with_context(|| format!("read {}", p.display()))?;
        let v: Vec<String> = s.lines().map(|l| l.trim_end().to_string()).filter(|l| !l.trim().is_empty()).collect();
        if v.is_empty() { return Err(anyhow!("no non-empty lines in {}", p.display())); }
        return Ok(v);
    }
    if !args.text.is_empty() {
        return Ok(vec![args.text.join(" ")]);
    }
    if !io::stdin().is_terminal() {
        let mut buf = String::new(); io::stdin().read_to_string(&mut buf)?;
        let t = buf.trim_end_matches(&['\n','\r'][..]).to_string();
        if !t.is_empty() { return Ok(vec![t]); }
    }
    Err(anyhow!("no input text provided (pass text, --from-file, or pipe stdin)"))
}

fn main() -> Result<()> {
    let mut args = Args::parse();
    if args.list_styles {
        for s in styles() { println!("{}  (dark {} light {})", s.name, s.dark, s.light); }
        return Ok(());
    }
    if args.styles {
        let list = styles();
        for (i,s) in list.iter().enumerate() { println!("{:>2}. {} ({}/{})", i+1, s.name, s.dark, s.light); }
        eprint!("Choose style number: ");
        io::stderr().flush().ok();
        let mut buf = String::new(); io::stdin().read_line(&mut buf)?;
        if let Ok(n) = buf.trim().parse::<usize>() { if n>=1 && n<=list.len() { args.style = Some(list[n-1].name.to_string()); } }
    }
    if let Some(path) = args.decode.clone() {
        let s = decode_image(&path)?;
        println!("{s}");
        return Ok(());
    }
    if args.scan {
        let s = scan_camera(&args.device, args.scan_timeout)?;
        println!("{s}");
        return Ok(());
    }

    let cfg = if args.no_config { FileConfig::default() } else { load_config() };
    if args.style.is_none() { args.style = cfg.style.clone(); }
    if !args.compact { if let Some(v)=cfg.compact { args.compact=v; } }
    if !args.no_color { if let Some(v)=cfg.no_color { args.no_color=v; } }
    if args.scale == 8 { if let Some(v)=cfg.scale { args.scale=v; } }
    if args.margin == 4 { if let Some(v)=cfg.margin { args.margin=v; } }
    if let Some(ec) = cfg.ec { if matches!(args.ec, Ec::M) { args.ec = match ec.to_ascii_uppercase().as_str() { "L"=>Ec::L, "Q"=>Ec::Q, "H"=>Ec::H, _=>Ec::M }; } }

    let (dark, light) = pick_style(args.style.as_deref(), args.dark.clone(), args.light.clone(), args.invert);
    let inputs = read_inputs(&args)?;

    let mut last_output = String::new();
    for (idx, text) in inputs.iter().enumerate() {
        let code = build_qr(text, &args.ec, args.qr_version)?;
        let matrix = qr_matrix(&code, args.margin);
        if args.info {
            eprintln!("{}", info_line(&code, text, &args));
        }
        match args.out_type {
            OutType::Terminal => {
                let rendered = render_terminal(&matrix, args.compact, args.no_color, &dark, &light)?;
                if let Some(outp) = &args.output {
                    let p = if inputs.len()>1 { numbered(outp, idx) } else { outp.clone() };
                    fs::write(&p, strip_ansi(&rendered)).with_context(|| format!("write {}", p.display()))?;
                    eprintln!("saved: {}", p.display());
                } else {
                    print!("{rendered}");
                }
                last_output = rendered;
            }
            OutType::Txt => {
                let rendered = render_txt(&matrix);
                if let Some(outp) = &args.output {
                    let p = if inputs.len()>1 { numbered(outp, idx) } else { outp.clone() };
                    fs::write(&p, &rendered)?;
                    eprintln!("saved: {}", p.display());
                } else { print!("{rendered}"); }
                last_output = rendered;
            }
            OutType::Svg => {
                let rendered = render_svg(&matrix, args.scale, &dark, &light);
                let outp = args.output.clone().unwrap_or_else(|| PathBuf::from("qr.svg"));
                let p = if inputs.len()>1 { numbered(&outp, idx) } else { outp };
                fs::write(&p, rendered)?;
                eprintln!("saved: {}", p.display());
            }
            OutType::Png => {
                let outp = args.output.clone().unwrap_or_else(|| PathBuf::from("qr.png"));
                let p = if inputs.len()>1 { numbered(&outp, idx) } else { outp };
                render_png(&matrix, args.scale, &dark, &light, &p)?;
                eprintln!("saved: {}", p.display());
            }
        }
    }
    let _ = last_output;
    Ok(())
}

fn numbered(p:&PathBuf, idx:usize) -> PathBuf {
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("qr");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("out");
    let parent = p.parent().unwrap_or_else(|| std::path::Path::new("."));
    parent.join(format!("{stem}-{}.{}", idx+1, ext))
}

fn strip_ansi(s:&str) -> String {
    let mut out = String::new(); let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') { chars.next(); while let Some(x)=chars.next() { if x.is_ascii_alphabetic() { break; } } continue; }
        }
        out.push(c);
    }
    out
}
