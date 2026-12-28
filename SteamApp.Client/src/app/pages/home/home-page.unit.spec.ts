import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { BehaviorSubject } from 'rxjs';
import { AuthService } from '../../services/auth/auth.service';
import { HomePage } from './home-page';

describe('HomePage', () => {
  let fixture: ComponentFixture<HomePage>;

  const user = new BehaviorSubject({ isAdmin: true });

  beforeEach(async () => {
    user.next({ isAdmin: true });
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [provideRouter([]), { provide: AuthService, useValue: { currentUser$: user } }],
    }).compileComponents();

    fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
  });

  it('presents checks and queue automation as the primary workflows', () => {
    const element: HTMLElement = fixture.nativeElement;
    const text = element.textContent ?? '';

    expect(text).toContain('Steam market intelligence and workflow automation');
    expect(text).toContain('Product Scanner');
    expect(text).toContain('Automated Queue');
    expect(text).toContain('preset combinations');
    expect(text).not.toContain('Web Scraper');
    expect(text).not.toContain('Pixels');
  });

  it('hides all queue links when the user loses admin access', () => {
    user.next({ isAdmin: false });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[href="/automatic-queue"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('a[href="/manual-checks"]')).toBeTruthy();
  });

  it('links the hero to active manual-check and queue routes', () => {
    const element: HTMLElement = fixture.nativeElement;
    const links = Array.from(element.querySelectorAll<HTMLAnchorElement>('.hero__actions a'));

    expect(links.map((link) => link.textContent?.trim())).toEqual([
      'Run a Manual Check',
      'Open Automated Queue',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/manual-checks',
      '/automatic-queue',
    ]);
  });

  it('omits links to admin catalog pages and the disconnected price-alert pages', () => {
    const element: HTMLElement = fixture.nativeElement;
    const hrefs = Array.from(element.querySelectorAll<HTMLAnchorElement>('a'), link => link.getAttribute('href'));

    for (const path of ['/games', '/game-urls', '/products', '/tags', '/wishlist']) {
      expect(hrefs).not.toContain(path);
    }
    expect(hrefs).not.toContain('/watch-list');
  });
});
