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
