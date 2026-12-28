use inf_codes_runtime::StorageFolder;
use std::{io, path::Path};
use tauri::{State, WebviewWindow, async_runtime::spawn_blocking};

fn open_folder(
    label: &str,
    directory: impl FnOnce() -> Result<std::path::PathBuf, ()>,
    open: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<(), ()> {
    if label != "main" {
        return Err(());
    }
    open(&directory()?).map_err(|_| ())
}

// No remote handler, node selector, URL or path argument.
#[tauri::command]
pub(super) async fn open_storage_folder(
    window: WebviewWindow,
    folder: State<'_, StorageFolder>,
) -> Result<(), ()> {
    let folder = folder.inner().clone();
    spawn_blocking(move || {
        open_folder(
            window.label(),
            || folder.path().map(Path::to_owned).map_err(|_| ()),
            |path| open::that_detached(path),
        )
    })
    .await
    .map_err(|_| ())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_main_window_can_open_the_native_folder() {
        let path = Path::new("groups/local/desktop");
        let mut opened = Vec::new();
        let mut open = |p: &Path| {
            opened.push(p.to_owned());
            Ok(())
        };
        assert!(open_folder("preview", || panic!(), &mut open).is_err());
        assert!(open_folder("main", || Err(()), &mut open).is_err());
        open_folder("main", || Ok(path.into()), &mut open).unwrap();
        assert_eq!(opened, [path]);
    }
}
