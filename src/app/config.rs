pub const APP_ID: &str = match option_env!("STREMIO_APP_ID") {
    Some(app_id) => app_id,
    None => match cfg!(debug_assertions) {
        true => "com.stremio.Stremio.Devel",
        false => "com.stremio.Stremio",
    },
};
pub const APP_NAME: &str = "Stremio";
pub const URI_SCHEME: &str = "stremio://";
pub const STYLE: &str = include_str!("style.css");
