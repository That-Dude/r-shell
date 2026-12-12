// Login autofill for Web tabs. Wrapped by `web_tabs.rs` as
//   (function (config) { <this file> })({"origin":…,"username":…,"password":…})
// and run in the top-level page after it loads, only when the page's origin is
// the saved connection's origin. Fills the first visible password box and the
// text box before it, once per page load. Never submits the form.
if (window.top !== window || location.origin !== config.origin) return;
if (window.__rshellAutofillDone) return;

var TEXT_TYPES = ['', 'text', 'email', 'tel'];

function usable(el) {
  if (el.disabled || el.readOnly || el.hidden || el.type === 'hidden') return false;
  var style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function isText(el) {
  return TEXT_TYPES.indexOf((el.getAttribute('type') || '').toLowerCase()) !== -1;
}

// Set the value the way typing would, so frameworks (React, ExtJS, …) see it.
function setValue(el, value) {
  var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  el.focus();
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  el.blur();
}

function usernameFieldFor(password) {
  var scope = password.form || document;
  var inputs = Array.prototype.filter.call(scope.querySelectorAll('input'), usable);
  var index = inputs.indexOf(password);
  for (var i = index - 1; i >= 0; i--) {
    if (isText(inputs[i])) return inputs[i];
  }
  for (var j = 0; j < inputs.length; j++) {
    var hint = (inputs[j].name || '') + ' ' + (inputs[j].id || '') + ' ' + (inputs[j].autocomplete || '');
    if (isText(inputs[j]) && /user|login|email|account/i.test(hint)) return inputs[j];
  }
  return null;
}

function tryFill() {
  var passwords = Array.prototype.filter.call(document.querySelectorAll('input[type="password"]'), usable);
  if (passwords.length === 0) return false;
  var password = passwords[0];
  var username = usernameFieldFor(password);
  if (username && config.username && !username.value) setValue(username, config.username);
  if (config.password && !password.value) setValue(password, config.password);
  window.__rshellAutofillDone = true;
  return true;
}

if (tryFill()) return;
// Single-page apps draw their login form after the page has loaded.
var observer = new MutationObserver(function () {
  if (tryFill()) observer.disconnect();
});
observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['style', 'class', 'hidden', 'type'],
});
setTimeout(function () { observer.disconnect(); }, 60000);
