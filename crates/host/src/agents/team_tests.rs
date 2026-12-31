//! Teams of agents with pretended models, which decide by what they are asked.

use std::{
    fs,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

use serde_json::{Value, json};
use tempfile::TempDir;

use super::{
    background::{JobAct, When},
    board::Verdict,
    fake::{FakeModel, Say},
    keys::MemoryKeys,
    models::Provider,
    review::Choice,
    talk::{Limits, Tools},
    team::{Job, Role, Run, Stage, Step},
    workshop::{Mode, Standing, Workshop, now},
};
use crate::live::session::tests::wait;

struct Hall {
    dir: TempDir,
    shop: Arc<Workshop>,
}

fn hall(files: &[(&str, &str)], mode: Mode) -> Hall {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    fs::create_dir_all(&root).unwrap();
    for (path, text) in files {
        fs::write(root.join(path), text).unwrap();
    }
    let shop = Workshop::open(&root, &dir.path().join("shop"));
    let (keys, servers) = (Arc::new(MemoryKeys::default()), Arc::default());
    shop.equip(Tools { keys, servers }, false);
    shop.change_settings(|settings| {
        let standing = Standing {
            mode,
            // Members never use it, whatever the owner allows.
            may_edit_live: true,
            may_run_any: false,
        };
        settings.programs.insert("marrow".to_owned(), standing);
    })
    .unwrap();
    Hall { dir, shop }
}

impl Hall {
    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.dir.path().join("project").join(path)).unwrap_or_default()
    }

    fn finish(&self, id: &str) -> Run {
        let find = || self.shop.runs().into_iter().find(|run| run.id == id);
        for _ in 0..600 {
            if let Some(run) = find().filter(|run| run.ended.is_some()) {
                return run;
            }
            thread::sleep(Duration::from_millis(50));
        }
        panic!("the team did not end: {:?}", find());
    }

    fn accept(&self, id: &str) {
        let view = self.shop.look_at(id).unwrap();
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
        self.shop.judge(id, &choices, "").unwrap();
    }
}

fn step(job: Job, mode: Mode, fake: &FakeModel) -> Step {
    Step {
        job,
        role: Role {
            name: format!("{job:?}er"),
            instructions: "Do it well.".to_owned(),
            model: fake.model(Provider::Openai),
            mode,
        },
    }
}

/// The task the agent was given first, and how many answers of tools it has had.
fn seen(asked: &Value) -> (String, usize) {
    let messages = asked["messages"].as_array().unwrap();
    let first = messages
        .iter()
        .find(|message| message["role"] == "user")
        .map(|message| message["content"].as_str().unwrap().to_owned());
    let tools = messages.iter().filter(|one| one["role"] == "tool").count();
    (first.unwrap(), tools)
}

fn last(asked: &Value) -> String {
    let messages = asked["messages"].as_array().unwrap();
    messages.last().unwrap()["content"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn replace(path: &str, old: &str, new: &str) -> Say {
    Say::Call(
        "edit",
        json!({ "path": path, "replace": [{ "old": old, "new": new }] }),
    )
}

#[test]
fn a_team_splits_builds_tests_reviews_and_gives_one_result() {
    let hall = hall(
        &[("a.txt", "a\n"), ("b.txt", "b\n"), ("c.txt", "c\n")],
        Mode::Free,
    );
    let planner = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => Say::Call("find", json!({ "files": "*.txt" })),
        // It may only read, whatever it tries.
        1 => Say::Call("edit", json!({ "path": "x.txt", "content": "x" })),
        2 => {
            assert!(last(asked).contains("only read"), "{}", last(asked));
            let part = |name: &str| json!({ "title": format!("Capital {name}"), "detail": name, "paths": [format!("{name}.txt")] });
            Say::Call(
                "plan",
                json!({ "parts": [part("a"), part("b"), part("c")] }),
            )
        }
        _ => Say::Text("Planned."),
    });
    let builder = FakeModel::thinking(|asked| {
        let (task, step) = seen(asked);
        let name = ["a", "b", "c"]
            .into_iter()
            .find(|name| task.contains(&format!("Your part: Capital {name}")));
        match (name, step) {
            (Some(name), 0) => replace(&format!("{name}.txt"), name, &name.to_uppercase()),
            (Some(_), 1) => Say::Call("submit", json!({ "intent": "A capital" })),
            // What was found goes to someone new, who sees what the others made.
            (None, 0) => {
                assert!(task.contains("b.txt:1: B is not enough"), "{task}");
                replace("b.txt", "B", "B!")
            }
            (None, 1) => Say::Call("submit", json!({ "intent": "More" })),
            _ => Say::Text("Done."),
        }
    });
    let tester = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => Say::Call("run", json!({ "command": "echo tested" })),
        1 => Say::Call("read", json!({ "path": "c.txt" })),
        2 => {
            assert!(last(asked).contains("1\tC"), "{}", last(asked));
            Say::Call("verdict", json!({ "passed": true, "text": "All of it" }))
        }
        _ => Say::Text("Tested."),
    });
    let rounds = AtomicUsize::new(0);
    let reviewer = FakeModel::thinking(move |asked| {
        let (task, step) = seen(asked);
        if step > 0 {
            return Say::Text("Reviewed.");
        }
        let findings = if rounds.fetch_add(1, Ordering::Relaxed) == 0 {
            assert!(task.contains("-a\n+A"), "{task}");
            json!([{ "path": "b.txt", "line": 1, "text": "B is not enough", "is_serious": true }])
        } else {
            assert!(task.contains("+B!"), "{task}");
            json!([{ "path": "a.txt", "line": 1, "text": "Fine, but short", "is_serious": false }])
        };
        Say::Call("report", json!({ "findings": findings }))
    });
    let steps = vec![
        step(Job::Plan, Mode::Read, &planner),
        step(Job::Build, Mode::Free, &builder),
        step(Job::Test, Mode::Free, &tester),
        step(Job::Review, Mode::Read, &reviewer),
    ];
    let id = hall
        .shop
        .start_team("Capitals", steps, Limits::default())
        .unwrap();
    let run = hall.finish(&id);
    assert_eq!((run.stage, &run.problem), (Stage::Done, &None), "{run:?}");
    assert_eq!(run.pieces.len(), 4);
    assert!(run.pieces.iter().all(|piece| piece.is_done));
    assert_eq!(run.tested, Some((true, "All of it".to_owned())));
    assert_eq!(run.findings.len(), 1);
    assert!(run.usage.input > 0 && run.usage.steps > 10);

    // One result, and nothing in the project before it was accepted.
    assert_eq!(hall.text("a.txt"), "a\n");
    let view = hall.shop.view();
    assert_eq!(view.works.len(), 1);
    assert!(view.works[0].intent.contains("Fine, but short"));
    assert_eq!(view.holds.len(), 3);
    assert_eq!(view.seats.len(), 1, "the members have gone");
    hall.accept(&run.work.unwrap());
    assert_eq!(
        [hall.text("a.txt"), hall.text("b.txt"), hall.text("c.txt")],
        ["A\n", "B!\n", "C\n"]
    );
    let view = hall.shop.view();
    assert!(view.holds.is_empty(), "{:?}", view.holds);
    assert_eq!(view.works[0].verdict, Verdict::Accepted);
}

#[test]
fn two_that_need_one_file_and_a_broken_connection_lose_nothing() {
    let hall = hall(&[("list.txt", "apples\npears\n")], Mode::Free);
    let planner = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => Say::Call(
            "plan",
            json!({ "parts": [
                { "title": "Prices", "detail": "" },
                { "title": "Colours", "detail": "" },
            ] }),
        ),
        _ => Say::Text("Planned."),
    });
    // The first one breaks off once after its edit, which holds the file of the other.
    let broke = AtomicUsize::new(0);
    let builder = FakeModel::thinking(move |asked| {
        let (task, step) = seen(asked);
        let heard = last(asked);
        if task.contains("Your part: Prices") {
            return match step {
                0 => replace("list.txt", "apples", "apples, 1 euro"),
                1 if broke.fetch_add(1, Ordering::Relaxed) == 0 => {
                    thread::sleep(Duration::from_millis(400));
                    Say::BreakOff
                }
                1 => {
                    assert!(heard.contains("broke off"), "{heard}");
                    Say::Call("submit", json!({ "intent": "Prices" }))
                }
                _ => Say::Text("Done."),
            };
        }
        if heard.contains("Your team has") {
            return Say::Text("Done.");
        }
        if heard.starts_with("Changed.") {
            return Say::Call("submit", json!({ "intent": "Colours" }));
        }
        if heard.contains("is changing list.txt") || heard.starts_with("Nothing new") {
            // As it was told: it goes on with something else until the file is free.
            return Say::Call("wait", json!({ "seconds": 1 }));
        }
        if step == 0 {
            // The other one begins.
            thread::sleep(Duration::from_millis(200));
        }
        replace("list.txt", "pears", "green pears")
    });
    let steps = vec![
        step(Job::Plan, Mode::Read, &planner),
        step(Job::Build, Mode::Free, &builder),
    ];
    let id = hall
        .shop
        .start_team("Better fruit", steps, Limits::default())
        .unwrap();
    let run = hall.finish(&id);
    assert_eq!(run.stage, Stage::Done, "{run:?}");
    let refusals = builder.heard().iter().any(|asked| {
        asked["messages"]
            .to_string()
            .contains("is changing list.txt")
    });
    assert!(refusals, "they did meet");
    hall.accept(&run.work.unwrap());
    assert_eq!(hall.text("list.txt"), "apples, 1 euro\ngreen pears\n");
}

#[test]
fn a_role_gets_no_more_than_the_owner_allows() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Read);
    let builder = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => replace("a.txt", "a", "b"),
        _ => {
            assert!(last(asked).contains("only read"), "{}", last(asked));
            Say::Text("I may not.")
        }
    });
    let steps = vec![step(Job::Build, Mode::Free, &builder)];
    let id = hall
        .shop
        .start_team("Change it", steps, Limits::default())
        .unwrap();
    let run = hall.finish(&id);
    assert_eq!(run.work, None);
    assert!(hall.shop.view().works.is_empty());
    assert_eq!(hall.text("a.txt"), "a\n");
}

#[test]
fn a_team_that_is_stopped_or_reaches_a_limit_hands_over_what_it_has() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let tester = FakeModel::new([Say::Slowly("one two three four five six seven", 400)]);
    let builder = || {
        FakeModel::thinking(|asked| match seen(asked).1 {
            0 => replace("a.txt", "a", "b"),
            1 => Say::Call("submit", json!({ "intent": "b" })),
            _ => Say::Text("Done."),
        })
    };
    let first = builder();
    let steps = vec![
        step(Job::Build, Mode::Free, &first),
        step(Job::Test, Mode::Free, &tester),
    ];
    let id = hall
        .shop
        .start_team("Stop me", steps, Limits::default())
        .unwrap();
    let find = |id: &str| hall.shop.runs().into_iter().find(|run| run.id == id);
    wait("it tests", || {
        find(&id).unwrap().stage == Stage::Testing && !tester.heard().is_empty()
    });
    hall.shop.stop_team(&id).unwrap();
    let run = hall.finish(&id);
    assert_eq!(run.stage, Stage::Stopped);
    let work = hall.shop.look_at(&run.work.unwrap()).unwrap();
    assert!(work.intent.contains("Not finished"), "{}", work.intent);
    hall.accept(&work.id);
    assert_eq!(hall.text("a.txt"), "b\n");

    // The copy of the first team does not get into the second one.
    fs::write(hall.dir.path().join("project/a.txt"), "a\n").unwrap();
    let second = builder();
    let steps = vec![
        step(Job::Build, Mode::Free, &second),
        step(Job::Test, Mode::Free, &tester),
    ];
    let limits = Limits {
        steps: 3,
        ..Limits::default()
    };
    let id = hall.shop.start_team("Little time", steps, limits).unwrap();
    let run = hall.finish(&id);
    assert_eq!(run.stage, Stage::Failed);
    assert!(run.problem.unwrap().contains("limit of 3 steps"));
    assert!(run.work.is_some());
}

#[test]
fn a_team_goes_on_when_its_work_is_sent_back() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let builder = FakeModel::thinking(|asked| {
        let (task, step) = seen(asked);
        let is_second = task.contains("Louder");
        match step {
            0 if is_second => replace("a.txt", "b", "B"),
            0 => replace("a.txt", "a", "b"),
            1 => Say::Call("submit", json!({ "intent": "b" })),
            _ => Say::Text("Done."),
        }
    });
    let steps = vec![step(Job::Build, Mode::Free, &builder)];
    let id = hall
        .shop
        .start_team("The next letter", steps, Limits::default())
        .unwrap();
    let work = hall.finish(&id).work.unwrap();
    hall.shop.send_back(&work, "Louder").unwrap();
    let mut run = hall.finish(&id);
    wait("there is another result", || {
        run = hall.finish(&id);
        run.work.as_ref().is_some_and(|other| *other != work)
    });
    hall.accept(&run.work.unwrap());
    assert_eq!(hall.text("a.txt"), "B\n");
}

#[test]
fn work_can_be_accepted_after_marrow_was_started_again() {
    let mut hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let builder = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => replace("a.txt", "a", "b"),
        1 => Say::Call("submit", json!({ "intent": "b" })),
        _ => Say::Text("Done."),
    });
    let steps = vec![step(Job::Build, Mode::Free, &builder)];
    let id = hall
        .shop
        .start_team("The next letter", steps, Limits::default())
        .unwrap();
    let work = hall.finish(&id).work.unwrap();
    hall.shop.close();
    let root = hall.dir.path().join("project");
    hall.shop = Workshop::open(&root, &hall.dir.path().join("shop"));
    assert_eq!(hall.shop.runs()[0].stage, Stage::Done);
    assert_eq!(hall.shop.view().holds.len(), 1);
    hall.accept(&work);
    assert_eq!(hall.text("a.txt"), "b\n");
    assert!(
        hall.shop.view().holds.is_empty(),
        "nobody else would free it"
    );
}

#[test]
fn waiting_tasks_are_done_one_after_the_other_and_do_not_pile_up() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let builder = FakeModel::thinking(|asked| match seen(asked).1 {
        0 => {
            let (task, _) = seen(asked);
            let name = if task.contains("First") { "one" } else { "two" };
            let args = json!({ "path": format!("{name}.txt"), "content": "x\n" });
            Say::Call("edit", args)
        }
        1 => Say::Call("submit", json!({ "intent": "x" })),
        _ => Say::Text("Done."),
    });
    let add = |goal: &str, when: When| {
        let act = JobAct::Add {
            goal: goal.to_owned(),
            steps: vec![step(Job::Build, Mode::Free, &builder)],
            limits: Limits::default(),
            when,
        };
        hall.shop.act_on_jobs(act)
    };
    assert!(add("Often", When::Every { minutes: 1 }).is_err());
    add("First", When::Next).unwrap();
    add("Second", When::Every { minutes: 60 }).unwrap();
    hall.shop.tend_jobs(now());
    wait("the first is done", || {
        let runs = hall.shop.runs();
        runs.len() == 1 && runs[0].ended.is_some()
    });
    assert_eq!(hall.shop.jobs().len(), 1, "one that is done leaves");
    assert_eq!(hall.text("one.txt"), "", "nothing before it is accepted");

    let hour = 60 * 60_000;
    hall.shop.tend_jobs(now() + hour);
    wait("the second is done", || {
        let runs = hall.shop.runs();
        runs.len() == 2 && runs.iter().all(|run| run.ended.is_some())
    });
    hall.shop.tend_jobs(now() + 3 * hour);
    assert_eq!(hall.shop.runs().len(), 2, "its result has not been seen");
    let id = hall.shop.jobs()[0].run.clone().unwrap();
    let run = hall.shop.runs().into_iter().find(|run| run.id == id);
    hall.accept(&run.unwrap().work.unwrap());
    assert_eq!(hall.text("two.txt"), "x\n");
    hall.shop.tend_jobs(now() + 5 * hour);
    assert_eq!(hall.shop.runs().len(), 3);
}

#[test]
fn turning_ai_off_ends_a_team() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let builder = FakeModel::thinking(|_| Say::Slowly("a b c d e f g h i j k l m n", 200));
    let steps = vec![step(Job::Build, Mode::Free, &builder)];
    let id = hall
        .shop
        .start_team("Go", steps, Limits::default())
        .unwrap();
    wait("it works", || !builder.heard().is_empty());
    hall.shop.close();
    assert_eq!(hall.finish(&id).stage, Stage::Stopped);
    let asked = builder.heard().len();
    thread::sleep(Duration::from_millis(300));
    assert_eq!(builder.heard().len(), asked);
}

#[test]
fn a_member_that_the_user_stops_is_not_started_again_by_its_team() {
    let hall = hall(&[("a.txt", "a\n")], Mode::Free);
    let builder = FakeModel::thinking(|_| Say::Slowly("a b c d e f g h i j k l m n", 200));
    let steps = vec![step(Job::Build, Mode::Free, &builder)];
    let id = hall
        .shop
        .start_team("Go", steps, Limits::default())
        .unwrap();
    wait("it works", || !builder.heard().is_empty());
    let member = hall.shop.runs()[0].pieces[0].agent.clone().unwrap();
    hall.shop.stop(&member, "Stopped by its owner").unwrap();
    assert_eq!(hall.finish(&id).stage, Stage::Stopped);
    assert_eq!(builder.heard().len(), 1);
}
