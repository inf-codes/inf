use inf_codes_runtime::ComputerUseFolder;
use tauri::{State, WebviewWindow, async_runtime::spawn_blocking};

fn from_main(label: &str, action: impl FnOnce() -> Result<(), ()>) -> Result<(), ()> {
    if label != "main" {
        return Err(());
    }
    action()
}

// Only the local main window can present a receipt from this server.
// The runtime reconstructs and verifies the directory without a path argument.
#[tauri::command]
pub(super) async fn open_computer_use_extension(
    window: WebviewWindow,
    folder: State<'_, ComputerUseFolder>,
    owner: String,
    scope: String,
    prepared: String,
) -> Result<(), ()> {
    let folder = folder.inner().clone();
    spawn_blocking(move || {
        from_main(window.label(), || {
            folder
                .open(&owner, &scope, &prepared, |path| open::that_detached(path))
                .map_err(|_| ())
        })
    })
    .await
    .map_err(|_| ())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_main_window_can_request_the_verified_extension_folder() {
        assert!(from_main("preview", || panic!()).is_err());
        assert!(from_main("main", || Err(())).is_err());
        let mut calls = 0;
        from_main("main", || {
            calls += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(calls, 1);
    }
}
