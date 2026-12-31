//! Live projects: the same project on several computers, edited together.
//!
//! `state` and `text` hold what everyone agrees on and merge it in any order, without touching the
//! disk or the network, so they can be tested with thousands of random histories.

pub mod net;
pub mod project;
pub mod protocol;
pub mod server;
pub mod session;
pub mod state;
pub mod store;
pub mod terminals;
pub mod text;

/// A random number. Tests can repeat the same ones, to play a failure again.
fn random<T>() -> T
where
    rand::distributions::Standard: rand::distributions::Distribution<T>,
{
    #[cfg(test)]
    if let Some(number) = REPEATED.with_borrow_mut(|random| random.as_mut().map(rand::Rng::r#gen)) {
        return number;
    }
    rand::random()
}

#[cfg(test)]
thread_local! {
    static REPEATED: std::cell::RefCell<Option<rand::rngs::StdRng>> =
        const { std::cell::RefCell::new(None) };
}
