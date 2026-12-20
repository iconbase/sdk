// iconbase 命令行 —— 数据从数据仓的 release 取。
// 不依赖站点:站点活着与否,这个命令都能用。
use std::path::PathBuf;

use clap::{CommandFactory, Parser, Subcommand};

use iconbase::safe::escape_terminal;
use iconbase::Iconbase;

const SITE: &str = "https://x-cmd.com/iconbase";

// ---- 文案的语言 ----
//
// 默认英文(这个 crate 发布在 crates.io 上,读者是国际用户);中文用 `--lang zh`
// 或 ICONBASE_LANG=zh;都不给就看系统 locale(zh_* → 中文,其余英文)。
// 与 JS 那份(src/i18n.mjs)是同一套规矩 —— CI 的对拍要求两边输出逐字节相同。
#[derive(Clone, Copy, PartialEq)]
enum Lang {
    Zh,
    En,
}

fn detect_lang(explicit: Option<&str>) -> Lang {
    let want = explicit.unwrap_or("").trim().to_lowercase();
    if want == "zh" {
        return Lang::Zh;
    }
    if want == "en" {
        return Lang::En;
    }
    let loc = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .or_else(|_| std::env::var("LANG"))
        .unwrap_or_default();
    if loc.to_lowercase().starts_with("zh") {
        Lang::Zh
    } else {
        Lang::En
    }
}

/// 从 argv 里先扫一遍 `--lang` —— clap 渲染帮助时我们好按这门语言写 about
fn lang_from_argv() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == "--lang")
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn about(lang: Lang) -> &'static str {
    match lang {
        Lang::Zh => "iconbase —— 架构图图标库的命令行",
        Lang::En => "iconbase —— the command line for the architecture-diagram icon library",
    }
}

fn t_no_match(lang: Lang, q: &str) -> String {
    match lang {
        Lang::Zh => format!("没有匹配「{q}」的图标"),
        Lang::En => format!("no icon matches \"{q}\""),
    }
}

fn t_sibling(lang: Lang) -> &'static str {
    match lang {
        Lang::Zh => "  同概念:",
        Lang::En => "  same concept: ",
    }
}

fn t_hits(lang: Lang, n: usize) -> String {
    match lang {
        Lang::Zh => format!("\n{n} 条"),
        Lang::En => format!("\n{n} hits"),
    }
}

fn t_written(lang: Lang, p: &str) -> String {
    match lang {
        Lang::Zh => format!("写到 {p}"),
        Lang::En => format!("written to {p}"),
    }
}

fn t_need_ids(lang: Lang) -> &'static str {
    match lang {
        Lang::Zh => "要给 --ids",
        Lang::En => "--ids is required",
    }
}

#[derive(Parser)]
#[command(
    name = "iconbase",
    version,
    about = "iconbase —— 架构图图标库的命令行",
    disable_help_subcommand = true
)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,

    /// release 基址(默认 latest release 的固定链接)
    #[arg(long, global = true, env = "ICONBASE_RELEASE")]
    release: Option<String>,

    /// 站点基址(默认线上)
    #[arg(long, global = true)]
    site: Option<String>,

    /// 文案语言(默认看系统 locale)
    #[arg(long, global = true, env = "ICONBASE_LANG")]
    lang: Option<String>,
}

#[derive(Subcommand)]
enum Cmd {
    /// 打印基址
    Api,
    /// 分类与每类多少枚
    Index,
    /// 搜图标
    Search {
        /// 搜索词
        query: String,
        /// 最多几条
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// 取一枚图标的 SVG
    Get {
        /// 图标 id
        id: String,
        /// 写到文件(不给就打到标准输出)
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// 取图标(data URI,给内嵌用)
    Icons {
        /// 逗号分隔的 id
        #[arg(long)]
        ids: String,
    },
}

fn main() {
    let lang0 = detect_lang(lang_from_argv().as_deref());
    // 一个字都没给:把用法打到标准输出,退出码 1(跟 JS 那份一样)
    if std::env::args().len() == 1 {
        let mut cmd = <Cli as CommandFactory>::command();
        cmd = cmd.about(about(lang0));
        println!("{}", cmd.render_help());
        std::process::exit(1);
    }
    let cli = Cli::parse();
    let lang = detect_lang(cli.lang.as_deref());
    let site = cli.site.clone().unwrap_or_else(|| SITE.to_string());
    let ib = Iconbase::with_base(cli.release.as_deref());

    if let Err(e) = run(&cli.cmd, &ib, &site, lang) {
        eprintln!("{}", escape_terminal(&e.to_string()));
        std::process::exit(2);
    }
}

fn run(cmd: &Cmd, ib: &Iconbase, site: &str, lang: Lang) -> Result<(), iconbase::Error> {
    match cmd {
        Cmd::Api => {
            println!("{}", ib.release.base());
            println!("{site}");
        }
        Cmd::Index => {
            let idx = ib.index()?;
            // 分类名是 release 给的 —— 控制字符要转义(ESC 序列能清屏、改标题、改剪贴板)
            for c in &idx.cats {
                println!("{:<14}{:>6}", escape_terminal(&c.cat), c.count);
            }
        }
        Cmd::Search { query, limit } => {
            let hits = ib.search(query, *limit)?;
            if hits.is_empty() {
                println!("{}", escape_terminal(&t_no_match(lang, query)));
            } else {
                for h in &hits {
                    // 英文优先给英文名,中文优先给中文名
                    let label = match lang {
                        Lang::En => {
                            if h.desc_en.is_empty() {
                                h.zh.clone()
                            } else {
                                h.desc_en.clone()
                            }
                        }
                        Lang::Zh => {
                            if h.zh.is_empty() {
                                h.desc_en.clone()
                            } else {
                                h.zh.clone()
                            }
                        }
                    };
                    let concept = if h.concept.is_empty() {
                        String::new()
                    } else {
                        format!(" [{}]", h.concept)
                    };
                    let sib = if h.siblings.is_empty() {
                        String::new()
                    } else {
                        let first: Vec<String> = h.siblings.iter().take(3).cloned().collect();
                        format!("{}{}", t_sibling(lang), first.join(" "))
                    };
                    // id / 名字 / 概念 / 兄弟都是 release 给的 —— 控制字符要转义
                    println!(
                        "{:<34} {:<14}{}{}",
                        escape_terminal(&h.id),
                        escape_terminal(&label),
                        escape_terminal(&concept),
                        escape_terminal(&sib)
                    );
                }
                println!("{}", t_hits(lang, hits.len()));
            }
        }
        Cmd::Get { id, out } => {
            let svg = ib.get(id)?;
            match out {
                Some(p) => {
                    std::fs::write(p, svg)?;
                    println!(
                        "{}",
                        escape_terminal(&t_written(lang, &p.display().to_string()))
                    );
                }
                None => print!("{svg}"),
            }
        }
        Cmd::Icons { ids } => {
            let list: Vec<&str> = ids
                .split(',')
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            if list.is_empty() {
                return Err(iconbase::Error::Missing(t_need_ids(lang).into()));
            }
            let map = ib.icons(&list)?;
            // data URI 里是 base64,不会带控制字符;但转义一下不吃亏
            println!("{}", escape_terminal(&serde_json::to_string_pretty(&map)?));
        }
    }
    Ok(())
}
