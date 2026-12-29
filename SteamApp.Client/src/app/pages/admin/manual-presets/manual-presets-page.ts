import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatButtonModule } from '@angular/material/button';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { forkJoin, Observable } from 'rxjs';
import { Game, GameUrl, ItemGroup, ManualCheckPreset, ScrapingModeEnum } from '../../../models';
import { GameService, GameUrlService, ItemGroupService, ManualCheckService } from '../../../services';
import { ManualCheckSetupDialogComponent, ManualCheckSetupDialogData } from '../../manual-mode-v2/manual-check-setup-dialog.component';

@Component({
  selector: 'steam-manual-presets-page',
  imports: [FormsModule, DatePipe, MatButtonModule, MatIconModule, MatMenuModule],
  templateUrl: './manual-presets-page.html',
  styleUrl: './manual-presets-page.scss',
})
export class ManualPresetsPage {
  private readonly context = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly checks = inject(ManualCheckService);
  private readonly groups = inject(ItemGroupService);
  private readonly dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly tabs = ['Presets', 'Groups', 'Assignments'] as const;
  tab: typeof this.tabs[number] = 'Presets';
  games: Game[] = [];
  lists: GameUrl[] = [];
  presets: ManualCheckPreset[] = [];
  itemGroups: ItemGroup[] = [];
  usage = new Map<number, { runs: number; lastUsed: string | null }>();
  gameId = 0;
  listId = 0;
  groupId = 0;
  groupName = '';
  search = '';
  status = 'All';
  assigned = new Set<number>();

  constructor() {
    this.busy.set(true);
    forkJoin({ games: inject(GameService).getAll(), lists: inject(GameUrlService).getAll() })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: ({ games, lists }) => {
          this.games = games.filter(game => game.isActive);
          this.lists = lists.filter(list => list.isActive && list.scrapingModeId === ScrapingModeEnum.ManualBatch);
          const game = this.games.find(x => x.id === Number(this.context.get('game'))) ?? this.games[0];
          this.changeGame(game?.id ?? 0);
        },
        error: () => this.failed(),
      });
  }

  get gameLists(): GameUrl[] {
    return this.lists.filter(list => list.gameId === this.gameId);
  }

  get visible(): ManualCheckPreset[] {
    const query = this.search.trim().toLowerCase();
    return this.presets.filter(p =>
      (!this.groupId || p.itemGroupId === this.groupId)
      && (this.status === 'All' || (p.isActive !== false) === (this.status === 'Active'))
      && (p.name + ' ' + (p.itemGroupName ?? '')).toLowerCase().includes(query));
  }

  changeGame(id: number): void {
    this.gameId = id;
    this.error.set('');
    this.status = 'All';
    this.search = '';
    this.groupId = 0;
    this.listId = this.gameLists.find(list => list.id === Number(this.context.get('list')))?.id
      ?? this.gameLists[0]?.id ?? 0;
    this.presets = [];
    this.itemGroups = [];
    this.reload();
  }

  reload(): void {
    this.busy.set(!!this.gameId);
    if (!this.gameId) {
      this.error.set('No active games are available.');
      return;
    }
    this.error.set('');
    forkJoin({
      presets: this.checks.getPresets(this.gameId),
      groups: this.groups.getByGame(this.gameId),
      usage: this.checks.getPresetUsage(this.gameId),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ({ presets, groups, usage }) => {
        this.presets = presets.filter(p => p.scope === 'global');
        this.itemGroups = groups;
        this.usage = new Map(usage.map(row => [row.presetId, row]));
        this.selectList(this.listId);
        this.busy.set(false);
      },
      error: () => this.failed(),
    });
  }

  selectList(id: number): void {
    this.listId = id;
    this.assigned = new Set(this.presets.filter(p => p.gameUrlIds.includes(id)).map(p => p.id));
  }

  edit(preset?: ManualCheckPreset): void {
    const list = this.gameLists.find(x => x.id === preset?.gameUrlIds[0]) ?? this.gameLists[0];
    const data: ManualCheckSetupDialogData = {
      managePresets: true, createPreset: !preset, gameId: this.gameId,
      gameName: this.games.find(g => g.id === this.gameId)?.name,
      gameUrls: this.gameLists, gameUrlId: list?.id, gameUrlName: list?.name ?? undefined,
      preselectedPresetId: preset?.id,
    };
    this.dialog.open(ManualCheckSetupDialogComponent, {
      data,
      width: '960px',
      maxWidth: '96vw',
      maxHeight: '92vh',
      panelClass: 'manual-check-setup-dialog-panel',
    })
      .afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.reload());
  }

  duplicate(preset: ManualCheckPreset): void {
    const name = prompt('Name for the shared copy', preset.name + ' copy')?.trim();
    if (name) this.save(this.checks.createGlobalPreset({ ...preset, name }));
  }

  remove(preset: ManualCheckPreset): void {
    if (confirm('Delete “' + preset.name + '”? Saved combinations may become unavailable.')) {
      this.save(this.checks.deleteGlobalPreset(preset.id));
    }
  }

  toggle(preset: ManualCheckPreset): void {
    this.save(this.checks.updateGlobalPreset(preset.id, { ...preset, isActive: preset.isActive === false }));
  }

  move(preset: ManualCheckPreset, itemGroupId: number | null): void {
    this.save(this.checks.updateGlobalPreset(preset.id, { ...preset, itemGroupId }));
  }

  renameGroup(group: ItemGroup): void {
    const name = prompt('Rename group for this game', group.name)?.trim();
    if (name && name !== group.name) {
      this.save(this.groups.rename(group.id, { gameId: this.gameId, name }));
    }
  }

  addGroup(): void {
    this.save(this.groups.create({ gameId: this.gameId, name: this.groupName.trim() }));
  }

  saveAssignments(): void {
    if (!this.listId || this.error()) return;
    this.save(this.checks.assignGlobalPresets(this.listId, [...this.assigned]));
  }

  private save(request: Observable<unknown>): void {
    this.busy.set(true);
    this.error.set('');
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.groupName = '';
        this.reload();
      },
      error: () => this.failed(),
    });
  }

  private failed(): void {
    this.presets = [];
    this.assigned.clear();
    this.busy.set(false);
    this.error.set('Unable to complete the request. Refresh and check your changes.');
  }
}
