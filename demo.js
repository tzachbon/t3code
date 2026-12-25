// Runs only while swapUI takes the listing's picture, and never installs. It opens a call, so the
// picture shows the call window. The microphone never answers, so no call is made.
navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
globalThis.swapuiDemo.focus = 'section[aria-label="Voice call"]';
const opening = setInterval(() => {
  const button = document.querySelector('button[aria-label="Talk to this chat"]');
  if (!button) return;
  clearInterval(opening);
  // A mouse click, so no button gets the keyboard focus ring.
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
}, 250);
