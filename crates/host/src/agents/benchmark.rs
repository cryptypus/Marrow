//! Sample tasks that can be done again and again, to compare agents: what succeeded, how long it
//! took and what it used. `cargo test -p marrow-host --lib benchmark -- --ignored --nocapture`
//!
//! It runs with a scripted model that knows the answers. So success says only that everything
//! around the model works, and time is what Marrow itself needs. With `MARROW_BENCH_URL` and
//! `MARROW_BENCH_MODEL` it asks a real one that needs no key, such as a local one.

use std::{
    env, fs,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use super::{
    fake::{FakeModel, Say},
    keys::MemoryKeys,
    models::{Model, Provider},
    review::Choice,
    talk::{Limits, Tools},
    team::{Job, Role, Step},
    workshop::{Mode, Standing, Workshop},
};

type Read<'a> = dyn Fn(&str) -> String + 'a;

struct Sample {
    name: &'static str,
    goal: &'static str,
    files: &'static [(&'static str, &'static str)],
    /// What the scripted model changes: file, old, new.
    answer: &'static [(&'static str, &'static str, &'static str)],
    is_right: fn(&Read) -> bool,
}

const SAMPLES: &[Sample] = &[
    Sample {
        name: "one word",
        goal: "In greeting.txt, correct the spelling of the word Helo.",
        files: &[("greeting.txt", "Helo world\n")],
        answer: &[("greeting.txt", "Helo", "Hello")],
        is_right: |read| read("greeting.txt").trim() == "Hello world",
    },
    Sample {
        name: "a wrong border",
        goal: "The function last in list.py fails for every list. Correct it.",
        files: &[(
            "list.py",
            "def last(items):\n    return items[len(items)]\n",
        )],
        answer: &[("list.py", "items[len(items)]", "items[-1]")],
        is_right: |read| {
            let text = read("list.py");
            text.contains("items[-1]") || text.contains("items[len(items) - 1]")
        },
    },
    Sample {
        name: "a name in three files",
        goal: "Rename the function fetch to load, in all files.",
        files: &[
            ("a.py", "def fetch(name):\n    return open(name).read()\n"),
            ("b.py", "from a import fetch\nprint(fetch('x'))\n"),
            ("c.py", "import a\na.fetch('y')\n"),
        ],
        answer: &[
            ("a.py", "def fetch", "def load"),
            (
                "b.py",
                "import fetch\nprint(fetch(",
                "import load\nprint(load(",
            ),
            ("c.py", "a.fetch", "a.load"),
        ],
        is_right: |read| {
            ["a.py", "b.py", "c.py"]
                .iter()
                .all(|path| read(path).contains("load") && !read(path).contains("fetch"))
        },
    },
];

/// Does what the sample says, one step with each answer.
fn scripted(sample: &'static Sample) -> FakeModel {
    FakeModel::thinking(move |asked: &Value| {
        let messages = asked["messages"].as_array().unwrap();
        let tools = messages.iter().filter(|one| one["role"] == "tool").count();
        let is_reviewer = asked["tools"].to_string().contains("\"report\"");
        if is_reviewer {
            return match tools {
                0 => Say::Call("report", json!({ "findings": [] })),
                _ => Say::Text("Reviewed."),
            };
        }
        match sample.answer.get(tools) {
            Some((path, old, new)) => Say::Call(
                "edit",
                json!({ "path": path, "replace": [{ "old": old, "new": new }] }),
            ),
            None if tools == sample.answer.len() => {
                Say::Call("submit", json!({ "intent": sample.goal }))
            }
            None => Say::Text("Done."),
        }
    })
}

fn real() -> Option<Model> {
    let (url, model) = (env::var("MARROW_BENCH_URL"), env::var("MARROW_BENCH_MODEL"));
    let model =
        json!({ "name": "bench", "provider": "openai", "url": url.ok()?, "model": model.ok()? });
    serde_json::from_value(model).ok()
}

fn measure(sample: &'static Sample, jobs: &[Job]) -> (bool, Duration, u64, u64) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    fs::create_dir_all(&root).unwrap();
    for (path, text) in sample.files {
        fs::write(root.join(path), text).unwrap();
    }
    let shop = Workshop::open(&root, &dir.path().join("shop"));
    let (keys, servers) = (Arc::new(MemoryKeys::default()), Arc::default());
    shop.equip(Tools { keys, servers }, false);
    shop.change_settings(|settings| {
        let standing = Standing {
            mode: Mode::Free,
            may_edit_live: false,
            may_run_any: false,
        };
        settings.programs.insert("marrow".to_owned(), standing);
    })
    .unwrap();
    let fake = scripted(sample);
    let model = real().unwrap_or_else(|| fake.model(Provider::Openai));
    let steps = jobs
        .iter()
        .map(|job| Step {
            job: *job,
            role: Role {
                name: format!("{job:?}"),
                instructions: String::new(),
                model: model.clone(),
                mode: Mode::Free,
            },
        })
        .collect();
    let limits = Limits {
        minutes: 5,
        ..Limits::default()
    };
    let began = Instant::now();
    let id = shop.start_team(sample.goal, steps, limits).unwrap();
    let run = loop {
        let run = shop.runs().into_iter().find(|run| run.id == id).unwrap();
        if run.ended.is_some() {
            break run;
        }
        thread::sleep(Duration::from_millis(5));
    };
    let took = began.elapsed();
    if let Some(work) = &run.work {
        let view = shop.look_at(work).unwrap();
        let choices: Vec<Choice> = view
            .files
            .iter()
            .map(|file| Choice {
                path: file.path.clone(),
                seen: file.seen.clone(),
                hunks: None,
                text: None,
            })
            .collect();
        shop.judge(work, &choices, "").unwrap();
    }
    let read = |path: &str| fs::read_to_string(root.join(path)).unwrap_or_default();
    let tokens = run.usage.input + run.usage.output;
    ((sample.is_right)(&read), took, run.usage.steps, tokens)
}

#[test]
#[ignore = "a measurement, to be run by hand"]
fn benchmark() {
    let is_real = real().is_some();
    println!(
        "model: {}",
        if is_real {
            "real"
        } else {
            "scripted, knows the answers"
        }
    );
    println!(
        "{:<24}{:<16}{:<9}{:>9}{:>7}{:>9}",
        "task", "who", "success", "ms", "steps", "tokens"
    );
    for sample in SAMPLES {
        for (who, jobs) in [
            ("builder", &[Job::Build][..]),
            ("with a review", &[Job::Build, Job::Review][..]),
        ] {
            let (is_right, took, steps, tokens) = measure(sample, jobs);
            println!(
                "{:<24}{who:<16}{:<9}{:>9}{steps:>7}{tokens:>9}",
                sample.name,
                if is_right { "yes" } else { "no" },
                took.as_millis(),
            );
            // The script knows the answers, so anything else is a mistake of Marrow.
            assert!(is_right || is_real, "{}", sample.name);
        }
    }
}
