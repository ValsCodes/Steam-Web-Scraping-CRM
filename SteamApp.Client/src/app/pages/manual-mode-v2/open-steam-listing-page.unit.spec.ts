import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';

import { ExternalLinkDisclosureService } from '../../services/external-link-disclosure.service';
import { ManualCheckService } from '../../services/manual-check/manual-check.service';
import { OpenSteamListingPage } from './open-steam-listing-page';

describe('OpenSteamListingPage', () => {
  const savedUrl = 'https://steamcommunity.com/market/listings/440/L%27Etranger';
  const canonicalUrl = 'https://steamcommunity.com/market/listings/440/L%27%C3%89tranger';
  let resolve: jasmine.Spy;
  let hasAccepted: jasmine.Spy;
  let navigate: jasmine.Spy;

  beforeEach(() => {
    resolve = jasmine.createSpy().and.returnValue(of(canonicalUrl));
    hasAccepted = jasmine.createSpy().and.returnValue(true);
    navigate = jasmine.createSpy().and.resolveTo(true);
    TestBed.configureTestingModule({
      imports: [OpenSteamListingPage],
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ url: savedUrl }) } } },
        { provide: ManualCheckService, useValue: { resolveListingUrl: resolve } },
        { provide: ExternalLinkDisclosureService, useValue: {
          hasAccepted,
          getDisclosureUrl: (url: string) => '/external-link-disclosure?target=' + encodeURIComponent(url),
        } },
        { provide: Router, useValue: { url: '/manual-checks/open-listing', navigateByUrl: navigate } },
      ],
    });
  });

  it('opens the canonical URL after consent', () => {
    const click = spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function (this: HTMLAnchorElement) {
      expect(this.href).toBe(canonicalUrl);
      expect(this.rel).toBe('noopener noreferrer');
    });
    const fixture = TestBed.createComponent(OpenSteamListingPage);
    fixture.detectChanges();

    expect(resolve).toHaveBeenCalledOnceWith(savedUrl);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('sends the canonical URL through disclosure before opening it', () => {
    hasAccepted.and.returnValue(false);
    const fixture = TestBed.createComponent(OpenSteamListingPage);
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledOnceWith(
      '/external-link-disclosure?target=' + encodeURIComponent(canonicalUrl),
      { replaceUrl: true },
    );
    expect(fixture.componentInstance.destination()).toBeNull();
  });

  it('offers the saved link if Steam is unavailable', () => {
    resolve.and.returnValue(throwError(() => new Error('Unavailable')));
    const fixture = TestBed.createComponent(OpenSteamListingPage);
    fixture.detectChanges();

    expect(fixture.componentInstance.destination()).toBe(savedUrl);
    expect(fixture.componentInstance.linkLabel()).toBe('Open saved Steam link');
  });

  it('rejects a resolved URL outside the original Steam app', () => {
    resolve.and.returnValue(of(canonicalUrl.replace('/440/', '/730/')));
    const click = spyOn(HTMLAnchorElement.prototype, 'click');
    const fixture = TestBed.createComponent(OpenSteamListingPage);
    fixture.detectChanges();

    expect(click).not.toHaveBeenCalled();
    expect(fixture.componentInstance.destination()).toBe(savedUrl);
  });
});
