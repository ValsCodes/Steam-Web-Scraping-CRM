import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { ManualCheckPresetWrite } from '../../models';
import { ManualCheckService } from './manual-check.service';
import * as g from '../general-data';

describe('ManualCheckService global presets', () => {
  let service: ManualCheckService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(ManualCheckService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('requests paged run history with the game and UTC date bounds', () => {
    const query = {
      gameId: 440, pageNumber: 2,
      fromUtc: '2026-08-15T00:00:00.000Z', toUtcExclusive: '2026-08-16T00:00:00.000Z',
    };
    const page = { items: [], pageNumber: 2, pageSize: 20, totalCount: 21, totalPages: 2 };
    service.getRunHistory(query).subscribe((result) => expect(result).toEqual(page));

    const request = http.expectOne((req) => req.url === `${g.localHost}api/manual-checks/runs/history`);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('pageNumber')).toBe('2');
    expect(request.request.params.get('gameId')).toBe('440');
    expect(request.request.params.get('fromUtc')).toBe(query.fromUtc);
    expect(request.request.params.get('toUtcExclusive')).toBe(query.toUtcExclusive);
    request.flush(page);
  });

  it('updates the complete preset and URL selection through the admin route', () => {
    const input: ManualCheckPresetWrite = {
      gameId: 1, gameUrlIds: [7, 8], itemGroupId: null, name: 'Global', listingLimit: 10,
      cooldownMinutes: null, cooldownSeconds: null,
      criteria: [{ conditionOperatorId: null, nameContains: null, valueContains: 'Unusual' }],
    };
    service.updateGlobalPreset(3, input).subscribe((saved) => expect(saved.id).toBe(3));

    const request = http.expectOne(`${g.localHost}api/admin/manual-check-presets/3`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(input);
    request.flush({ ...input, id: 3 });
  });

  it('deletes through the admin route', () => {
    let completed = false;
    service.deleteGlobalPreset(3).subscribe(() => completed = true);

    const request = http.expectOne(`${g.localHost}api/admin/manual-check-presets/3`);
    expect(request.request.method).toBe('DELETE');
    request.flush(null);
    expect(completed).toBeTrue();
  });
});
