//! Keys for models, in the system's keychain. They are written from the window and read only here;
//! nothing gives one back to a window, a file, the log or an agent.

use std::{collections::HashMap, sync::Mutex};

use crate::{Error, Result, live::net::lock};

pub trait Keys: Send + Sync {
    fn read(&self, name: &str) -> Result<Option<String>>;
    /// Nothing takes it away.
    fn write(&self, name: &str, key: Option<&str>) -> Result<()>;
}

/// Credential Manager on Windows, Keychain on macOS, the Secret Service on Linux.
pub struct SystemKeys {
    /// Under which the keys stand there.
    pub service: String,
}

impl SystemKeys {
    fn entry(&self, name: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, name).map_err(refused)
    }
}

fn refused(error: keyring::Error) -> Error {
    Error::unknown(format!("The system's keychain could not be used: {error}"))
}

impl Keys for SystemKeys {
    fn read(&self, name: &str) -> Result<Option<String>> {
        match self.entry(name)?.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(refused(error)),
        }
    }

    fn write(&self, name: &str, key: Option<&str>) -> Result<()> {
        let entry = self.entry(name)?;
        match key {
            Some(key) => entry.set_password(key).map_err(refused),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(refused(error)),
            },
        }
    }
}

/// Forgets everything at the end. For tests, which must not touch the user's keychain.
#[derive(Default)]
pub struct MemoryKeys(Mutex<HashMap<String, String>>);

impl Keys for MemoryKeys {
    fn read(&self, name: &str) -> Result<Option<String>> {
        Ok(lock(&self.0).get(name).cloned())
    }

    fn write(&self, name: &str, key: Option<&str>) -> Result<()> {
        let mut keys = lock(&self.0);
        match key {
            Some(key) => keys.insert(name.to_owned(), key.to_owned()),
            None => keys.remove(name),
        };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run by hand with `cargo test keychain -- --ignored`: it uses the real one, under a name of
    /// its own, and leaves nothing behind.
    #[test]
    #[ignore = "uses the keychain of this computer"]
    fn the_keychain_keeps_a_key() {
        let name = "a test";
        let keys = SystemKeys {
            service: "Test of Marrow, may be deleted".to_owned(),
        };
        keys.write(name, Some("not a real key")).unwrap();
        assert_eq!(keys.read(name).unwrap().unwrap(), "not a real key");
        keys.write(name, None).unwrap();
        assert_eq!(keys.read(name).unwrap(), None);
        keys.write(name, None).unwrap();
    }
}
