//! The native menu.
//!
//! Deliberately small. Product navigation lives in the deck — the app's own
//! window chrome — where it can show live state that a menu cannot: how much of
//! the fleet is configured, which agents need attention, whether the backend is
//! answering. Rebuilding that as a tree of labels would be a worse copy of
//! something the user can already see.
//!
//! So this menu keeps what the operating system owns and the webview cannot
//! provide for itself: the application menu macOS expects, clipboard and undo
//! for text fields, window commands, and the two links that belong in the
//! system browser rather than in the workspace window.
//!
//! The few items that *are* product actions exist because macOS users look for
//! them in the menu bar, and they emit [`MENU_EVENT`] rather than implementing
//! anything — the Angular shell owns the one implementation, which the keyboard
//! and the workspace panel reach too.

#[cfg(target_os = "macos")]
use tauri::menu::AboutMetadataBuilder;
use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Runtime};

#[cfg(debug_assertions)]
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

/// Event carrying an action id to the frontend.
pub const MENU_EVENT: &str = "glassbeetle://menu";

/// The API's own interactive documentation, served by the running backend.
const API_DOCS_URL: &str = "http://localhost:3000/api/docs";
const REPOSITORY_URL: &str = "https://github.com/Open-Glassbeetle/glassbeetle";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MenuItemSpec {
    id: &'static str,
    label: &'static str,
    accelerator: Option<&'static str>,
}

// Starting a conversation is what the app is for, so it takes the key every
// app gives to "new"; creating an agent moves to Shift.
const NEW_CHAT: MenuItemSpec = MenuItemSpec {
    id: "new-chat",
    label: "New Chat",
    accelerator: Some("CmdOrCtrl+N"),
};
const NEW_AGENT: MenuItemSpec = MenuItemSpec {
    id: "new-agent",
    label: "New Agent…",
    accelerator: Some("CmdOrCtrl+Shift+A"),
};
const SEARCH: MenuItemSpec = MenuItemSpec {
    id: "search",
    label: "Search Workspace…",
    accelerator: Some("CmdOrCtrl+K"),
};
const TOGGLE_SIDEBAR: MenuItemSpec = MenuItemSpec {
    id: "toggle-sidebar",
    label: "Toggle Sidebar",
    accelerator: Some("CmdOrCtrl+B"),
};
const WORKSPACE_ACTIONS: &[MenuItemSpec] = &[NEW_CHAT, NEW_AGENT, SEARCH, TOGGLE_SIDEBAR];

const API_DOCS: MenuItemSpec = MenuItemSpec {
    id: "api-docs",
    label: "API Reference",
    accelerator: None,
};
const REPOSITORY: MenuItemSpec = MenuItemSpec {
    id: "repository",
    label: "Source Repository",
    accelerator: None,
};
const HELP_ITEMS: &[MenuItemSpec] = &[API_DOCS, REPOSITORY];

#[cfg(debug_assertions)]
const DEVTOOLS: MenuItemSpec = MenuItemSpec {
    id: "devtools",
    label: "Developer Tools",
    accelerator: Some("CmdOrCtrl+Alt+I"),
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MenuRoute<'a> {
    OpenUrl(&'a str),
    #[cfg(debug_assertions)]
    ToggleDevtools,
    ForwardToFrontend(&'a str),
}

fn route_action(id: &str) -> MenuRoute<'_> {
    match id {
        id if id == API_DOCS.id => MenuRoute::OpenUrl(API_DOCS_URL),
        id if id == REPOSITORY.id => MenuRoute::OpenUrl(REPOSITORY_URL),
        #[cfg(debug_assertions)]
        id if id == DEVTOOLS.id => MenuRoute::ToggleDevtools,
        action => MenuRoute::ForwardToFrontend(action),
    }
}

fn build_item<R: Runtime>(
    app: &AppHandle<R>,
    spec: MenuItemSpec,
) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let builder = MenuItemBuilder::with_id(spec.id, spec.label);
    let builder = match spec.accelerator {
        Some(accel) => builder.accelerator(accel),
        None => builder,
    };
    builder.build(app)
}

/// Builds the menu.
///
/// Accelerators match what the shell already binds, so the menu reflects the
/// keyboard rather than competing with it.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let new_chat = build_item(app, WORKSPACE_ACTIONS[0])?;
    let new_agent = build_item(app, WORKSPACE_ACTIONS[1])?;
    let search = build_item(app, WORKSPACE_ACTIONS[2])?;
    let toggle_sidebar = build_item(app, WORKSPACE_ACTIONS[3])?;

    let help_items: Vec<_> = HELP_ITEMS
        .iter()
        .map(|spec| build_item(app, *spec))
        .collect::<tauri::Result<_>>()?;

    // The application menu is macOS-only. Elsewhere Quit belongs in the first
    // in-window submenu instead.
    #[cfg(target_os = "macos")]
    let app_menu = {
        let about = AboutMetadataBuilder::new()
            .name(Some("Glassbeetle"))
            .version(Some(env!("CARGO_PKG_VERSION")))
            .comments(Some(
                "A local-first workspace for configuring and running AI agents.",
            ))
            .website(Some(REPOSITORY_URL))
            .build();

        SubmenuBuilder::new(app, "Glassbeetle")
            .about(Some(about))
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?
    };

    #[allow(unused_mut)]
    let mut workspace = SubmenuBuilder::new(app, "Workspace")
        .item(&new_chat)
        .item(&new_agent)
        .item(&search)
        .separator()
        .item(&toggle_sidebar);

    #[cfg(not(target_os = "macos"))]
    {
        workspace = workspace.separator().quit();
    }

    let workspace = workspace.build()?;

    // Without these the standard text shortcuts do nothing in the webview's
    // input fields — the single clearest way an app can feel like a web page in
    // a window rather than a desktop application.
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    #[allow(unused_mut)]
    let mut window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .fullscreen()
        .separator()
        .close_window();

    #[cfg(debug_assertions)]
    {
        let devtools = build_item(app, DEVTOOLS)?;
        window = window.separator().item(&devtools);
    }

    let window = window.build()?;

    let mut help = SubmenuBuilder::new(app, "Help");
    for item in &help_items {
        help = help.item(item);
    }
    let help = help.build()?;

    let menu = Menu::new(app)?;

    #[cfg(target_os = "macos")]
    menu.append(&app_menu)?;

    menu.append_items(&[&workspace, &edit, &window, &help])?;

    Ok(menu)
}

/// Routes a menu selection.
///
/// Anything the webview cannot do for itself is handled here; everything else
/// is forwarded to the Angular shell, which owns the single implementation.
pub fn handle<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match route_action(id) {
        MenuRoute::OpenUrl(url) => open(app, url),

        #[cfg(debug_assertions)]
        MenuRoute::ToggleDevtools => {
            if let Some(window) = app.get_webview_window("main") {
                if window.is_devtools_open() {
                    window.close_devtools();
                } else {
                    window.open_devtools();
                }
            }
        }

        MenuRoute::ForwardToFrontend(action) => {
            if let Err(error) = app.emit(MENU_EVENT, action) {
                log::error!("could not deliver menu action '{action}': {error}");
            }
        }
    }
}

/// Opens a URL in the user's browser rather than in the app's own window.
///
/// The workspace window is the product; replacing its contents with a web page
/// would be a one-way trip with no way back to where the user was.
fn open<R: Runtime>(app: &AppHandle<R>, url: &str) {
    if let Err(error) = app.opener().open_url(url, None::<&str>) {
        log::error!("could not open {url}: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    /// Every action id that the native menu forwards to the Angular shell over
    /// `glassbeetle://menu`, kept in lockstep with `ShellAction` in
    /// `apps/web/src/app/core/desktop/desktop.service.ts`.
    const EXPECTED_SHELL_ACTION_IDS: &[&str] =
        &["new-chat", "new-agent", "search", "toggle-sidebar"];

    #[test]
    fn menu_event_constant_matches_frontend_contract() {
        assert_eq!(MENU_EVENT, "glassbeetle://menu");
    }

    #[test]
    fn workspace_action_ids_are_unique_and_match_shell_contract() {
        let ids: Vec<&str> = WORKSPACE_ACTIONS.iter().map(|spec| spec.id).collect();
        let unique: HashSet<&str> = ids.iter().copied().collect();
        assert_eq!(unique.len(), ids.len(), "menu action ids must be unique");
        assert_eq!(ids, EXPECTED_SHELL_ACTION_IDS);
        assert!(WORKSPACE_ACTIONS
            .iter()
            .all(|spec| spec.accelerator.is_some()));
    }

    #[test]
    fn route_action_routes_rust_owned_items_locally_and_forwards_shell_actions() {
        assert_eq!(route_action("api-docs"), MenuRoute::OpenUrl(API_DOCS_URL));
        assert_eq!(
            route_action("repository"),
            MenuRoute::OpenUrl(REPOSITORY_URL)
        );
        #[cfg(debug_assertions)]
        assert_eq!(route_action("devtools"), MenuRoute::ToggleDevtools);

        for &id in EXPECTED_SHELL_ACTION_IDS {
            assert_eq!(route_action(id), MenuRoute::ForwardToFrontend(id));
        }

        // All help items are handled in Rust rather than forwarded.
        for item in HELP_ITEMS {
            assert!(
                matches!(route_action(item.id), MenuRoute::OpenUrl(_)),
                "expected help item '{}' to open externally",
                item.id
            );
        }
    }

    #[test]
    fn handle_emits_menu_event_with_action_id_for_shell_actions() {
        let app = tauri::test::mock_app();
        let received = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = Arc::clone(&received);

        app.listen(MENU_EVENT, move |event| {
            let payload: String =
                serde_json::from_str(event.payload()).expect("menu event payload is a JSON string");
            sink.lock().unwrap().push(payload);
        });

        for spec in WORKSPACE_ACTIONS {
            handle(app.handle(), spec.id);
        }

        let emitted = received.lock().unwrap().clone();
        assert_eq!(emitted, EXPECTED_SHELL_ACTION_IDS);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn handle_devtools_does_not_emit_menu_event() {
        let app = tauri::test::mock_app();
        let received = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = Arc::clone(&received);

        app.listen(MENU_EVENT, move |event| {
            sink.lock().unwrap().push(event.payload().to_string());
        });

        handle(app.handle(), DEVTOOLS.id);
        assert!(
            received.lock().unwrap().is_empty(),
            "devtools must be handled in Rust, not emitted to {MENU_EVENT}"
        );
    }

    // `muda` (Tauri's menu backend on macOS) creates `NSMenuItem` instances and
    // panics if called off the AppKit main thread, which `cargo test`'s worker
    // threads do not run on. On Linux and Windows we can still drive `build()`
    // directly against `mock_app()`.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn build_creates_expected_submenus_and_items() {
        use tauri::menu::MenuItemKind;

        fn collect_items<R: Runtime>(menu: &Menu<R>) -> Vec<(String, String)> {
            fn walk_submenu<R: Runtime>(
                submenu: &tauri::menu::Submenu<R>,
                out: &mut Vec<(String, String)>,
            ) {
                for item in submenu.items().expect("submenu items should be readable") {
                    match item {
                        MenuItemKind::MenuItem(entry) => {
                            let text = entry.text().expect("menu item text should be readable");
                            out.push((entry.id().as_ref().to_string(), text));
                        }
                        MenuItemKind::Submenu(nested) => walk_submenu(&nested, out),
                        MenuItemKind::Predefined(_)
                        | MenuItemKind::Check(_)
                        | MenuItemKind::Icon(_) => {}
                    }
                }
            }

            let mut out = Vec::new();
            for item in menu
                .items()
                .expect("top-level menu items should be readable")
            {
                if let MenuItemKind::Submenu(submenu) = item {
                    walk_submenu(&submenu, &mut out);
                }
            }
            out
        }

        let app = tauri::test::mock_app();
        let menu = build(app.handle()).expect("menu should build against mock runtime");

        let top_level_titles: Vec<String> = menu
            .items()
            .expect("top-level items")
            .into_iter()
            .filter_map(|item| match item {
                MenuItemKind::Submenu(sub) => sub.text().ok(),
                _ => None,
            })
            .collect();
        assert_eq!(
            top_level_titles,
            vec!["Workspace", "Edit", "Window", "Help"]
        );

        let items = collect_items(&menu);
        for spec in WORKSPACE_ACTIONS.iter().chain(HELP_ITEMS.iter()) {
            assert!(
                items
                    .iter()
                    .any(|(id, text)| id == spec.id && text == spec.label),
                "expected menu item '{}' ({}) in built menu; found {items:?}",
                spec.id,
                spec.label
            );
        }

        #[cfg(debug_assertions)]
        assert!(items
            .iter()
            .any(|(id, text)| id == DEVTOOLS.id && text == DEVTOOLS.label));
    }
}
