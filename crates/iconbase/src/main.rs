// iconbase 命令行 —— 数据从数据仓的 release 取。
// 不依赖站点:站点活着与否,这个命令都能用。
use std::path::PathBuf;

use clap::{Parser, Subcommand};

use iconbase::Iconbase;

const SITE: &str = "https://x-cmd.com/iconbase";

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
    // 一个字都没给:把用法打到标准输出,退出码 1(跟 JS 那份一样)
    if std::env::args().len() == 1 {
        let mut cmd = <Cli as clap::CommandFactory>::command();
        println!("{}", cmd.render_help());
        std::process::exit(1);
    }
    let cli = Cli::parse();
    let site = cli.site.clone().unwrap_or_else(|| SITE.to_string());
    let ib = Iconbase::with_base(cli.release.as_deref());

    if let Err(e) = run(&cli.cmd, &ib, &site) {
        eprintln!("{e}");
        std::process::exit(2);
    }
}

fn run(cmd: &Cmd, ib: &Iconbase, site: &str) -> Result<(), iconbase::Error> {
    match cmd {
        Cmd::Api => {
            println!("{}", ib.release.base());
            println!("{site}");
        }
        Cmd::Index => {
            let idx = ib.index()?;
            for c in &idx.cats {
                println!("{:<14}{:>6}", c.cat, c.count);
            }
        }
        Cmd::Search { query, limit } => {
            let hits = ib.search(query, *limit)?;
            if hits.is_empty() {
                println!("没有匹配「{query}」的图标");
            } else {
                for h in &hits {
                    let label = if h.zh.is_empty() {
                        h.desc_en.clone()
                    } else {
                        h.zh.clone()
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
                        format!("  同概念:{}", first.join(" "))
                    };
                    println!("{:<34} {:<14}{}{}", h.id, label, concept, sib);
                }
                println!("\n{} 条", hits.len());
            }
        }
        Cmd::Get { id, out } => {
            let svg = ib.get(id)?;
            match out {
                Some(p) => {
                    std::fs::write(p, svg)?;
                    println!("写到 {}", p.display());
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
                return Err(iconbase::Error::Missing("要给 --ids".into()));
            }
            let map = ib.icons(&list)?;
            println!("{}", serde_json::to_string_pretty(&map)?);
        }
    }
    Ok(())
}
