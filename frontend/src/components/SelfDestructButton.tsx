import { useState } from 'react';

/** The red button on the admin page's Health part. It does nothing: it's only for pressing. */
export function SelfDestructButton() {
  const [on, setOn] = useState(false);

  function press() {
    setOn((was) => !was);
  }

  let cap = 'OFF';
  if (on) cap = 'ON';

  return (
    <section className="adm-card adm-sd" aria-label="Self-Destruct">
      <span className="adm-sd-title">Self-Destruct</span>
      <div className="adm-sd-housing">
        <button type="button" className="adm-sd-btn" aria-pressed={on} aria-label="Self-Destruct" onClick={press}>
          <span className="adm-sd-cap">{cap}</span>
        </button>
      </div>
      <span className="adm-sd-warn">DO NOT PRESS</span>
    </section>
  );
}
