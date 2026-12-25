import { CommonModule } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from '../../services/auth/auth.service';
import { Component, computed, inject } from '@angular/core';
import { RouterModule } from '@angular/router';

type HomeSectionCard = {
  title: string;
  route: string;
  category: string;
  description: string;
  cta: string;
  accent: 'catalog' | 'ops' | 'scrape';
};

type Workflow = {
  title: string;
  summary: string;
  steps: readonly string[];
};

@Component({
  selector: 'steam-home-page',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './home-page.html',
  styleUrl: './home-page.scss',
})
export class HomePage {
  private readonly user = toSignal(inject(AuthService).currentUser$);
  readonly isAdmin = computed(() => this.user()?.isAdmin === true);

  private readonly allSpotlightCards: readonly HomeSectionCard[] = [
    {
      title: 'Manual Checks',
      route: '/manual-checks',
      category: 'Rules and Analysis',
      description:
        'Run reusable criteria against Steam listings, combine presets, and review outcomes while the check is still running.',
      cta: 'Run a Check',
      accent: 'scrape',
    },
    {
      title: 'Automated Queue',
      route: '/automatic-queue',
      category: 'Workflow Automation',
      description:
        'Arrange checks and delays into repeatable queues, then follow each block through a frozen run history.',
      cta: 'Open Queue',
      accent: 'ops',
    },
  ];

  private readonly allWorkspaces: readonly HomeSectionCard[] = [
    {
      title: 'Watch List',
      route: '/watch-list',
      category: 'Monitoring',
      description: 'Keep active watch targets visible so operators can maintain market tracking coverage.',
      cta: 'Open Watch List',
      accent: 'ops',
    },
    {
      title: 'Manual Checks',
      route: '/manual-checks',
      category: 'Analysis',
      description: 'Run presets or preset combinations with live progress, outcome filters, pause, and rerun controls.',
      cta: 'Open Manual Checks',
      accent: 'scrape',
    },
    {
      title: 'Automated Queue',
      route: '/automatic-queue',
      category: 'Automation',
      description: 'Build ordered check-and-delay recipes and inspect their execution history.',
      cta: 'Open Automated Queue',
      accent: 'ops',
    },
  ];

  readonly spotlightCards = computed(() => this.visibleCards(this.allSpotlightCards));
  readonly workspaces = computed(() => this.visibleCards(this.allWorkspaces));

  private visibleCards(cards: readonly HomeSectionCard[]) {
    return cards.filter(card => this.isAdmin() || card.route !== '/automatic-queue');
  }

  readonly workflows: readonly Workflow[] = [
    {
      title: 'Build Market Context (Admin)',
      summary: 'Create the catalog foundation that gives every rule and result a stable context.',
      steps: [
        'Create a game entry as the main context.',
        'Add the Steam market URL used for listing checks.',
        'Create products and connect their tags and item groups.',
        'Maintain current stock and monitoring targets as the catalog evolves.',
      ],
    },
    {
      title: 'Run Repeatable Listing Analysis',
      summary: 'Turn a matching idea into a reusable check with observable results.',
      steps: [
        'Create criteria and save them as a preset.',
        'Run one preset or combine multiple same-game presets.',
        'Filter live results by pending, matched, no match, or failed.',
        'Review the frozen setup later or rerun it from history.',
      ],
    },
    {
      title: 'Automate a Check Sequence',
      summary: 'Compose repeatable operations without losing the detail of each individual check.',
      steps: [
        'Create an automated queue for a game and source.',
        'Add preset, preset-combination, private-template, or delay blocks.',
        'Start the queue and follow progress block by block.',
        'Use run snapshots to understand exactly what was evaluated.',
      ],
    },
  ];
}
