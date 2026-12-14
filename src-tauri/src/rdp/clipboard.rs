//! Text clipboard sharing over the RDP clipboard channel (CLIPRDR).
//!
//! The channel calls this backend synchronously while it processes a server
//! message, and the backend cannot call the channel back. It records what
//! the session loop must do next in `actions`; the loop drains them after
//! each server message and each local clipboard update.
//!
//! Local text arrives from the viewer (`InputCommand::Clipboard`) and is
//! offered to the server with delayed rendering: only the format is
//! announced, and the text is sent when a remote application pastes.
//! Server text is fetched as soon as the server announces it, so it is
//! already on the local clipboard when the user pastes.

use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardFormatId, ClipboardGeneralCapabilityFlags, FileContentsRequest,
    FileContentsResponse, FormatDataRequest, FormatDataResponse, LockDataId,
    OwnedFormatDataResponse,
};

/// The largest text either side may transfer, in UTF-8 bytes.
pub(crate) const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;

/// Work for the session loop, which owns the channel.
#[derive(Debug)]
pub(super) enum ClipAction {
    /// Send the local format list (text, or nothing) to the server.
    Advertise,
    /// Request the server's clipboard in this format.
    Fetch(ClipboardFormatId),
    /// Answer the server's request for the local text.
    Answer(OwnedFormatDataResponse),
    /// Text the server copied, for the local clipboard.
    RemoteText(String),
}

#[derive(Debug, Default)]
pub(super) struct TextClipboard {
    /// The local text offered to the server.
    local: Option<String>,
    /// What the server's clipboard holds as far as this side knows: the
    /// text last offered or last fetched. `None` after a non-text copy.
    remote: Option<String>,
    /// The format of the fetch in flight.
    fetching: Option<ClipboardFormatId>,
    actions: Vec<ClipAction>,
}

ironrdp_core::impl_as_any!(TextClipboard);

impl TextClipboard {
    /// Formats to announce for the current local text.
    pub(super) fn formats(&self) -> Vec<ClipboardFormat> {
        match &self.local {
            Some(text) if !text.is_empty() => {
                vec![ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT)]
            }
            _ => Vec::new(),
        }
    }

    /// Records new local text. Returns whether the server must be told:
    /// text the server already holds, such as the text it just copied
    /// coming back from the local clipboard, is not offered again.
    pub(super) fn set_local(&mut self, text: String) -> bool {
        if text.is_empty() || text.len() > MAX_TEXT_BYTES || self.remote.as_deref() == Some(&text) {
            return false;
        }
        self.remote = Some(text.clone());
        self.local = Some(text);
        true
    }

    pub(super) fn take_actions(&mut self) -> Vec<ClipAction> {
        std::mem::take(&mut self.actions)
    }

    fn answer(&self, format: ClipboardFormatId) -> OwnedFormatDataResponse {
        let Some(text) = self.local.as_deref() else {
            return OwnedFormatDataResponse::new_error();
        };
        let text = to_crlf(text);
        match format {
            ClipboardFormatId::CF_UNICODETEXT => OwnedFormatDataResponse::new_unicode_string(&text),
            ClipboardFormatId::CF_TEXT | ClipboardFormatId::CF_OEMTEXT => {
                OwnedFormatDataResponse::new_string(&text)
            }
            _ => OwnedFormatDataResponse::new_error(),
        }
    }
}

/// Windows applications expect CRLF line breaks.
fn to_crlf(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 32);
    let mut previous = '\0';
    for ch in text.chars() {
        if ch == '\n' && previous != '\r' {
            out.push('\r');
        }
        out.push(ch);
        previous = ch;
    }
    out
}

/// Local clipboards use LF line breaks.
fn from_crlf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

impl CliprdrBackend for TextClipboard {
    fn temporary_directory(&self) -> &str {
        ".cliprdr"
    }

    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES
    }

    fn on_ready(&mut self) {
        // Text copied while the channel was starting was not offered yet.
        if self.local.is_some() {
            self.actions.push(ClipAction::Advertise);
        }
    }

    fn on_request_format_list(&mut self) {
        // The channel finishes starting only after the first format list.
        self.actions.push(ClipAction::Advertise);
    }

    fn on_process_negotiated_capabilities(&mut self, _capabilities: ClipboardGeneralCapabilityFlags) {}

    fn on_remote_copy(&mut self, available_formats: &[ClipboardFormat]) {
        let has = |id| available_formats.iter().any(|format| format.id() == id);
        let format = [ClipboardFormatId::CF_UNICODETEXT, ClipboardFormatId::CF_TEXT]
            .into_iter()
            .find(|id| has(*id));
        // The server owns the clipboard now; until its text arrives, any
        // local text is worth offering again.
        self.remote = None;
        self.local = None;
        self.fetching = format;
        if let Some(format) = format {
            self.actions.push(ClipAction::Fetch(format));
        }
    }

    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        let answer = self.answer(request.format);
        self.actions.push(ClipAction::Answer(answer));
    }

    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        let Some(format) = self.fetching.take() else {
            return;
        };
        if response.is_error() || response.data().len() > MAX_TEXT_BYTES * 2 {
            return;
        }
        let decoded = if format == ClipboardFormatId::CF_UNICODETEXT {
            response.to_unicode_string()
        } else {
            response.to_string()
        };
        match decoded {
            Ok(text) if !text.is_empty() => {
                let text = from_crlf(&text);
                self.remote = Some(text.clone());
                self.actions.push(ClipAction::RemoteText(text));
            }
            Ok(_) => {}
            Err(error) => tracing::warn!("RDP clipboard: unreadable text from the server: {error}"),
        }
    }

    // Files are never offered, so the server has no file contents to ask
    // for, and none are fetched from it.
    fn on_file_contents_request(&mut self, _request: FileContentsRequest) {}

    fn on_file_contents_response(&mut self, _response: FileContentsResponse<'_>) {}

    fn on_lock(&mut self, _data_id: LockDataId) {}

    fn on_unlock(&mut self, _data_id: LockDataId) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(response: &OwnedFormatDataResponse) -> Vec<u8> {
        response.data().to_vec()
    }

    #[test]
    fn local_text_is_offered_once_and_answered_with_crlf() {
        let mut clip = TextClipboard::default();
        assert!(clip.formats().is_empty());
        assert!(clip.set_local("a\nb".into()));
        assert!(!clip.set_local("a\nb".into()), "the server already holds it");
        assert_eq!(clip.formats(), vec![ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT)]);

        clip.on_format_data_request(FormatDataRequest { format: ClipboardFormatId::CF_UNICODETEXT });
        clip.on_format_data_request(FormatDataRequest { format: ClipboardFormatId::CF_TEXT });
        clip.on_format_data_request(FormatDataRequest { format: ClipboardFormatId::CF_DIB });
        let actions = clip.take_actions();
        let [ClipAction::Answer(unicode), ClipAction::Answer(ansi), ClipAction::Answer(image)] = &actions[..] else {
            panic!("unexpected actions: {actions:?}");
        };
        assert_eq!(unicode.to_unicode_string().unwrap(), "a\r\nb");
        assert_eq!(data(ansi), b"a\r\nb\0");
        assert!(image.is_error());
        assert!(clip.take_actions().is_empty());
    }

    #[test]
    fn remote_text_is_fetched_and_not_offered_back() {
        let mut clip = TextClipboard::default();
        clip.set_local("local".into());
        clip.on_remote_copy(&[
            ClipboardFormat::new(ClipboardFormatId::CF_TEXT),
            ClipboardFormat::new(ClipboardFormatId::CF_UNICODETEXT),
        ]);
        assert!(matches!(
            clip.take_actions()[..],
            [ClipAction::Fetch(ClipboardFormatId::CF_UNICODETEXT)]
        ));
        assert!(clip.formats().is_empty(), "the server owns the clipboard");

        clip.on_format_data_response(OwnedFormatDataResponse::new_unicode_string("x\r\ny"));
        let actions = clip.take_actions();
        assert!(matches!(&actions[..], [ClipAction::RemoteText(text)] if text == "x\ny"));
        // The viewer writes it locally and sends it back on the next focus.
        assert!(!clip.set_local("x\ny".into()));
        assert!(clip.set_local("new".into()));

        // A response nobody asked for is ignored.
        clip.on_format_data_response(OwnedFormatDataResponse::new_unicode_string("late"));
        assert!(clip.take_actions().is_empty());
    }

    #[test]
    fn non_text_copies_and_failures_change_nothing_locally() {
        let mut clip = TextClipboard::default();
        clip.on_remote_copy(&[ClipboardFormat::new(ClipboardFormatId::CF_DIB)]);
        assert!(clip.take_actions().is_empty());

        clip.on_remote_copy(&[ClipboardFormat::new(ClipboardFormatId::CF_TEXT)]);
        assert!(matches!(clip.take_actions()[..], [ClipAction::Fetch(ClipboardFormatId::CF_TEXT)]));
        clip.on_format_data_response(OwnedFormatDataResponse::new_error());
        assert!(clip.take_actions().is_empty());

        assert!(!clip.set_local(String::new()));
        assert!(!clip.set_local("x".repeat(MAX_TEXT_BYTES + 1)));
    }

    #[test]
    fn starting_advertises_and_ready_reoffers_text_copied_meanwhile() {
        let mut clip = TextClipboard::default();
        clip.on_request_format_list();
        clip.on_ready();
        assert!(matches!(clip.take_actions()[..], [ClipAction::Advertise]));

        let mut clip = TextClipboard::default();
        clip.on_request_format_list();
        clip.set_local("early".into());
        clip.on_ready();
        assert!(matches!(clip.take_actions()[..], [ClipAction::Advertise, ClipAction::Advertise]));
    }

    #[test]
    fn line_breaks_convert_both_ways() {
        assert_eq!(to_crlf("a\nb\r\nc\n"), "a\r\nb\r\nc\r\n");
        assert_eq!(from_crlf("a\r\nb\r\n"), "a\nb\n");
    }
}
