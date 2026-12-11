import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { ExternalLinkDirective, openableSteamUrl, steamMarketListingAppId } from '../../common';
import { ExternalLinkDisclosureService } from '../../services/external-link-disclosure.service';
import { ManualCheckService } from '../../services/manual-check/manual-check.service';

@Component({
  selector: 'steam-open-listing-page',
  standalone: true,
  imports: [ExternalLinkDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="p-6" aria-live="polite">
      <p>{{ status() }}</p>
      @if (destination(); as url) {
        <a [steamExternalLink]="url" steamExternalLinkReturnUrl="/manual-checks"
           class="underline">{{ linkLabel() }}</a>
      }
    </main>
  `,
})
export class OpenSteamListingPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly manualChecks = inject(ManualCheckService);
  private readonly disclosure = inject(ExternalLinkDisclosureService);

  readonly status = signal('Checking the Steam Market address…');
  readonly destination = signal<string | null>(null);
  readonly linkLabel = signal('Open Steam listing');

  ngOnInit(): void {
    const params = this.route.snapshot.queryParamMap;
    const url = params.get('url') ?? '';
    const appId = steamMarketListingAppId(url);
    const openInSteam = params.get('steam') === '1';
    if (!appId) {
      this.status.set('This Steam Market listing URL is invalid.');
      return;
    }

    this.manualChecks.resolveListingUrl(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (resolvedUrl) => {
          if (steamMarketListingAppId(resolvedUrl) !== appId) {
            this.offerOriginalUrl(url, openInSteam);
            return;
          }

          const target = openableSteamUrl(resolvedUrl, openInSteam)!;
          if (!this.disclosure.hasAccepted()) {
            void this.router.navigateByUrl(this.disclosure.getDisclosureUrl(target, '/manual-checks'), {
              replaceUrl: true,
            });
            return;
          }

          this.destination.set(target);
          this.status.set('Opening the Steam listing…');
          const link = document.createElement('a');
          link.href = target;
          link.rel = 'noopener noreferrer';
          link.click();
        },
        error: () => this.offerOriginalUrl(url, openInSteam),
      });
  }

  private offerOriginalUrl(url: string, openInSteam: boolean): void {
    this.status.set('Steam could not confirm the listing address.');
    this.destination.set(openableSteamUrl(url, openInSteam));
    this.linkLabel.set('Open saved Steam link');
  }
}
