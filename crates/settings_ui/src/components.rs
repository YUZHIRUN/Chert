mod dropdown;
mod font_picker;
mod icon_theme_picker;
mod input_field;
mod number_field;
mod ollama_model_picker;
mod section_items;
mod theme_picker;

pub use dropdown::*;
pub use font_picker::font_picker;
pub(crate) use icon_theme_picker::icon_theme_label;
pub use icon_theme_picker::icon_theme_picker;
pub use input_field::*;
pub use number_field::*;
pub use ollama_model_picker::render_ollama_model_picker;
pub use section_items::*;
pub use theme_picker::theme_picker;

pub(crate) fn field_focus(
    style: gpui::StyleRefinement,
    cx: &gpui::App,
) -> gpui::StyleRefinement {
    use gpui::{Styled as _, BoxShadow, px};
    use theme::ActiveTheme as _;
    let accent = cx.theme().colors().text_accent;
    style.border_color(accent.opacity(0.5))
        .shadow(vec![BoxShadow::new(px(0.), px(0.), accent.opacity(0.16)).spread_radius(px(3.))])
}
