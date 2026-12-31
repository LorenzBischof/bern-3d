// The feedback form (#feedback in index.html). It goes with a link to the view shown to the address in the form's `action`,
// feedback/worker.js, which opens a GitHub issue. Without an address there is no button for it (docs/feedback.md).

const TURNSTILE = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

// Shows the button. `view` returns the part of the view's link after the #.
export function offerFeedback(view) {
  const button = document.getElementById('feedback-button'), form = document.getElementById('feedback');
  const { sitekey } = form.dataset;
  if (!form.getAttribute('action') || !sitekey) return;
  const said = form.querySelector('[role=status]'), send = form.querySelector('[type=submit]');
  const { text } = form.elements;

  // only once there is little left
  const count = () => {
    const { length } = text.value;
    form.querySelector('.count').textContent = length < text.maxLength - 100 ? '' : `${length} / ${text.maxLength}`;
  };
  text.oninput = count;
  count();

  let broken = false;   // whether what is said is that the spam check is broken
  // words, and a link after them
  function say(words, link, href) {
    broken = false;
    said.textContent = words;
    if (!href) return;
    const a = Object.assign(document.createElement('a'), { href, target: '_blank', rel: 'noopener', textContent: link });
    said.append(' ', a);
  }
  const instead = (words) => say(words, 'Write on GitHub instead', 'https://github.com/LorenzBischof/bern-3d/issues/new');

  let sending = false, passed = false;
  const update = () => { send.disabled = sending || !passed; };

  // Cloudflare's check against spam, asked for only once the form is opened. It shows itself only when it needs a click, and adds
  // its answer to the form as a field.
  let widget, asked = false;
  function check() {
    if (asked) return;
    asked = true;
    const failed = () => {
      passed = false;
      update();
      if (said.textContent) return;   // how the last text went
      instead('The spam check could not load.');
      broken = true;
    };
    const script = Object.assign(document.createElement('script'), { src: TURNSTILE });
    script.onerror = () => {
      script.remove();
      asked = false;   // again when the form is next opened
      failed();
    };
    script.onload = () => {
      widget = window.turnstile.render(form.querySelector('.check'), {
        // the flexible one is at least 300 px wide
        sitekey, appearance: 'interaction-only', size: innerWidth < 356 ? 'compact' : 'flexible', theme: 'light',
        callback() {
          passed = true;
          update();
          if (broken) say('');
        },
        'expired-callback'() {
          passed = false;
          update();
        },
        'error-callback': failed,
      });
    };
    document.head.append(script);
  }

  function show(open) {
    form.hidden = !open;
    button.setAttribute('aria-expanded', open);
    if (open) {
      check();
      text.focus();
    } else button.focus();
  }
  button.onclick = () => show(form.hidden);
  form.querySelector('.close').onclick = () => show(false);
  form.onkeydown = (event) => { if (event.key === 'Escape') show(false); };

  form.onsubmit = async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    data.set('view', view());
    sending = text.readOnly = true;
    update();
    say('Sending…');
    try {
      const response = await fetch(form.action, { method: 'POST', body: data });
      const { url, error } = await response.json();
      if (response.ok) {
        text.value = '';
        count();
        say('Thank you!', 'See it on GitHub', url);
      } else instead(error);
    } catch {
      instead('The feedback could not be sent.');
    }
    sending = text.readOnly = passed = false;
    update();
    window.turnstile.reset(widget);   // an answer counts once; the next one enables the button again
  };
  button.hidden = false;
}
