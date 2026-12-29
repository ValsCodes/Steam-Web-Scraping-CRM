import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { catchError } from 'rxjs/operators';

import {
  ManualCheckCombination,
  ManualCheckConditionOperator,
  ManualCheckHistoryPage,
  ManualCheckHistoryQuery,
  ManualCheckPreset,
  ManualCheckPresetWrite,
  ManualCheckRunAccepted,
  ManualCheckRunDetail,
  ManualCheckRunRequest,
  ManualCheckRunSummary,
} from '../../models';
import { handleError } from '../error-handler';
import * as g from '../general-data';

@Injectable({ providedIn: 'root' })
export class ManualCheckService {
  private readonly baseUrl = `${g.localHost}api/manual-checks`;

  constructor(private readonly http: HttpClient) {}

  pending(id: number, isQueue: boolean) {
    return this.http.get<import('../../pages/manual-mode-v2/pending-products.component').PendingProduct[]>(
      `${this.baseUrl}/pending/${id}`, { params: { isQueue } });
  }

  requeue(id: number, isQueue: boolean, listId: number, productId: number) {
    return this.http.delete<void>(`${this.baseUrl}/pending/${id}/${listId}/${productId}`, { params: { isQueue } });
  }

  skip(id: number, isQueue: boolean, listId: number, productId: number, persistent: boolean) {
    return this.http.post<void>(`${this.baseUrl}/pending/${id}/${listId}/${productId}`, {}, { params: { isQueue, persistent } });
  }

  exclusions(listId: number) {
    return this.http.get<number[]>(`${this.baseUrl}/exclusions/${listId}`);
  }

  restore(listId: number, productId: number) {
    return this.http.delete<void>(`${this.baseUrl}/exclusions/${listId}/${productId}`);
  }

  recordOpen(feature: 'batch' | 'selection'): void {
    this.http.post<void>(`${this.baseUrl}/opens/${feature}`, {}).subscribe({ error: () => undefined });
  }

  resolveListingUrl(url: string): Observable<string> {
    return this.http.get(`${this.baseUrl}/listing-url`, {
      params: { url },
      responseType: 'text',
    });
  }

  getConditionOperators(): Observable<ManualCheckConditionOperator[]> {
    return this.http
      .get<ManualCheckConditionOperator[]>(`${this.baseUrl}/condition-operators`)
      .pipe(catchError(handleError));
  }

  getPresets(gameId?: number, gameUrlId?: number): Observable<ManualCheckPreset[]> {
    let params = new HttpParams();
    if (gameId !== undefined) {
      params = params.set('gameId', gameId);
    }
    if (gameUrlId !== undefined) {
      params = params.set('gameUrlId', gameUrlId);
    }
    return this.http
      .get<ManualCheckPreset[]>(`${this.baseUrl}/presets`, { params })
      .pipe(catchError(handleError));
  }

  getCombinations(gameId: number): Observable<ManualCheckCombination[]> {
    // The setup dialog handles this optional lookup inline so an error cannot block a single check.
    return this.http.get<ManualCheckCombination[]>(`${this.baseUrl}/combinations`, { params: { gameId } });
  }

  saveCombination(input: ManualCheckCombination): Observable<ManualCheckCombination> {
    return this.http.post<ManualCheckCombination>(`${this.baseUrl}/combinations`, input)
      .pipe(catchError(handleError));
  }

  createPreset(input: ManualCheckPresetWrite): Observable<ManualCheckPreset> {
    return this.http
      .post<ManualCheckPreset>(`${this.baseUrl}/presets`, input)
      .pipe(catchError(handleError));
  }

  updatePreset(id: number, input: ManualCheckPresetWrite): Observable<ManualCheckPreset> {
    return this.http
      .put<ManualCheckPreset>(`${this.baseUrl}/presets/${id}`, input)
      .pipe(catchError(handleError));
  }

  deletePreset(id: number): Observable<void> {
    return this.http
      .delete<void>(`${this.baseUrl}/presets/${id}`)
      .pipe(catchError(handleError));
  }

  getPresetUsage(gameId: number): Observable<{ presetId: number; runs: number; lastUsed: string | null }[]> {
    return this.http.get<{ presetId: number; runs: number; lastUsed: string | null }[]>(
      g.localHost + 'api/admin/manual-check-presets/usage/' + gameId,
    ).pipe(catchError(handleError));
  }

  createGlobalPreset(input: ManualCheckPresetWrite): Observable<ManualCheckPreset> {
    return this.http.post<ManualCheckPreset>(g.localHost + 'api/admin/manual-check-presets', input)
      .pipe(catchError(handleError));
  }

  updateGlobalPreset(id: number, input: ManualCheckPresetWrite): Observable<ManualCheckPreset> {
    return this.http
      .put<ManualCheckPreset>(`${g.localHost}api/admin/manual-check-presets/${id}`, input)
      .pipe(catchError(handleError));
  }

  assignGlobalPresets(listId: number, presetIds: number[]): Observable<void> {
    return this.http.put<void>(g.localHost + 'api/admin/manual-check-presets/lists/' + listId, presetIds)
      .pipe(catchError(handleError));
  }

  deleteGlobalPreset(id: number): Observable<void> {
    return this.http
      .delete<void>(`${g.localHost}api/admin/manual-check-presets/${id}`)
      .pipe(catchError(handleError));
  }

  createRun(input: ManualCheckRunRequest): Observable<ManualCheckRunAccepted> {
    return this.http
      .post<ManualCheckRunAccepted>(`${this.baseUrl}/runs`, input)
      .pipe(catchError(handleError));
  }

  getRuns(gameId?: number, take = 100): Observable<ManualCheckRunSummary[]> {
    let params = new HttpParams().set('take', take);
    if (gameId !== undefined) {
      params = params.set('gameId', gameId);
    }
    return this.http
      .get<ManualCheckRunSummary[]>(`${this.baseUrl}/runs`, { params })
      .pipe(catchError(handleError));
  }

  getRunHistory(query: ManualCheckHistoryQuery): Observable<ManualCheckHistoryPage> {
    let params = new HttpParams().set('pageNumber', query.pageNumber);
    if (query.gameId !== undefined) {
      params = params.set('gameId', query.gameId);
    }
    if (query.fromUtc) {
      params = params.set('fromUtc', query.fromUtc);
    }
    if (query.toUtcExclusive) {
      params = params.set('toUtcExclusive', query.toUtcExclusive);
    }
    return this.http
      .get<ManualCheckHistoryPage>(`${this.baseUrl}/runs/history`, { params })
      .pipe(catchError(handleError));
  }

  getRun(id: number): Observable<ManualCheckRunDetail> {
    return this.http
      .get<ManualCheckRunDetail>(`${this.baseUrl}/runs/${id}`)
      .pipe(catchError(handleError));
  }

  cancelRun(id: number): Observable<ManualCheckRunDetail> {
    return this.http
      .post<ManualCheckRunDetail>(`${this.baseUrl}/runs/${id}/cancel`, {})
      .pipe(catchError(handleError));
  }

  clonePreset(id: number): Observable<ManualCheckPreset> {
    return this.http
      .post<ManualCheckPreset>(`${this.baseUrl}/presets/${id}/clone`, {})
      .pipe(catchError(handleError));
  }

  pauseRun(id: number): Observable<ManualCheckRunDetail> {
    return this.http
      .post<ManualCheckRunDetail>(`${this.baseUrl}/runs/${id}/pause`, {})
      .pipe(catchError(handleError));
  }

  continueRun(id: number): Observable<ManualCheckRunAccepted> {
    return this.http
      .post<ManualCheckRunAccepted>(`${this.baseUrl}/runs/${id}/continue`, {})
      .pipe(catchError(handleError));
  }

  updateListingLimit(id: number, listingLimit: number): Observable<ManualCheckRunDetail> {
    return this.http
      .put<ManualCheckRunDetail>(`${this.baseUrl}/runs/${id}/listing-limit`, { listingLimit })
      .pipe(catchError(handleError));
  }

  rerun(id: number): Observable<ManualCheckRunAccepted> {
    return this.http
      .post<ManualCheckRunAccepted>(`${this.baseUrl}/runs/${id}/rerun`, {})
      .pipe(catchError(handleError));
  }
}
