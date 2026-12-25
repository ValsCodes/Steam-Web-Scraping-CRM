// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://steamcommunity.com/id/example/inventory/"}
import { expect, test } from 'vitest';
import { watch } from '../src/steam/watch';

const tick = () => new Promise(resolve => setTimeout(resolve, 70));

test.each(['/id/example/inventory/', '/market/activelistings'])(
  'badges stay inside the current TF2 preview on %s', async path => {
    history.replaceState(null, '', path);
    document.body.replaceChildren();
    const stop = watch();
    try {
      await tick();
      document.body.innerHTML = `
        <div>
          <div id="art"><img alt="Bovine Blazemaker Mk.II Stickybomb Launcher"
            src="https://community.fastly.steamstatic.com/economy/image/example"></div>
          <div role="separator"></div>
          <h1><span>Bovine Blazemaker Mk.II Stickybomb Launcher</span></h1>
          <div><a href="https://store.steampowered.com/app/440/Team_Fortress_2">TF2</a></div>
          <div>
            <div style="--white-space: pre-line">Commando Grade Stickybomb Launcher (Factory New)</div>
            <div id="line" style="--white-space: pre-line">Sheen: Team Shine</div>
            <div style="--white-space: pre-line">Killstreaks Active</div>
          </div>
        </div>
        <div style="--white-space: pre-line">Killstreaker: Flames</div>`;
      await tick();
      const art = document.querySelector('#art')!;
      expect(art.querySelectorAll('.tf2ks-group > span')).toHaveLength(1);
      art.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      expect(document.querySelector('.tf2ks-tip')?.textContent).toBe('Sheen: Team Shine');
      document.querySelector('#line')!.firstChild!.nodeValue = 'Sheen: Hot Rod';
      await tick();
      expect(art.querySelector('[aria-label="Sheen: Hot Rod"]')).toBeTruthy();
      document.querySelector('#line')!.textContent = '(Airborne Enemy Kills: 0)';
      await tick();
      expect(art.querySelector('.tf2ks-green')?.getAttribute('aria-label')?.split(':')[0]).toBe('Airborne Enemies Killed');
      document.querySelector('img')!.alt = 'Professional Killstreak Knife Kit Fabricator';
      await tick();
      expect(art.querySelector('.tf2ks-group')).toBeNull();
      document.querySelector('h1')!.textContent = document.querySelector('img')!.alt;
      document.querySelector('#line')!.textContent = '(Killstreaker: Flames, Sheen: Mean Green)';
      await tick();
      expect(art.querySelectorAll('.tf2ks-group > span')).toHaveLength(2);
      document.querySelector('a')!.href = 'https://store.steampowered.com/app/4400/';
      await tick();
      expect(art.querySelector('.tf2ks-group')).toBeNull();
    } finally { stop(); }
  });
