import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { catchError } from 'rxjs/operators';


import { handleError } from '../error-handler';
import * as g from '../general-data';
import {
  CreateGameUrlProduct,
  GameUrlProduct,
  GameUrlProductCurrentStock,
  ProductRating,
  GameUrlProductStockHistoryPage,
} from '../../models';

@Injectable({
  providedIn: 'root'
})
export class GameUrlProductService {
  private readonly controller = 'api/game-url-products';
  private readonly baseUrl = `${g.localHost}${this.controller}`;

  private readonly inventoryUrl = `${g.localHost}api/my-inventory`;

  constructor(private http: HttpClient) {}

  // GET: /api/game-url-products
  moveProduct(listId: number, productId: number, position: number, previousOrder: number[]): Observable<void> {
    return this.http.put<void>(this.baseUrl + '/' + listId + '/order', { productId, position, previousOrder })
      .pipe(catchError(handleError));
  }

  getAll(): Observable<GameUrlProduct[]> {
    return this.http
      .get<GameUrlProduct[]>(this.baseUrl)
      .pipe(catchError(handleError));
  }

  // GET: /api/game-url-products/{productId}/{gameUrlId}
  exists(productId: number, gameUrlId: number): Observable<void> {
    return this.http
      .get<void>(`${this.baseUrl}/${productId}/${gameUrlId}`)
      .pipe(catchError(handleError));
  }

  // GET: /api/game-url-products/{gameUrlId}
  existsByGameUrl(gameUrlId: number): Observable<GameUrlProduct[]> {
    return this.http
      .get<GameUrlProduct[]>(`${this.baseUrl}/${gameUrlId}`)
      .pipe(catchError(handleError));
  }

  setRating(productId: number, score: number): Observable<ProductRating> {
    return this.http.put<ProductRating>(`${g.localHost}api/my-ratings/${productId}`, { score })
      .pipe(catchError(handleError));
  }

  setFavorites(gameUrlId: number, productIds: readonly number[], isFavorite: boolean): Observable<void> {
    return this.http.put<void>(`${g.localHost}api/my-favorites/${gameUrlId}`, { productIds, isFavorite })
      .pipe(catchError(handleError));
  }

  // POST: /api/game-url-products
  create(input: CreateGameUrlProduct): Observable<void> {
    return this.http
      .post<void>(this.baseUrl, input)
      .pipe(catchError(handleError));
  }

  // PUT: /api/game-url-products/{gameUrlId}/bulk (complete desired product selection)
  bulkSync(gameUrlId: number, productIds: readonly number[]): Observable<void> {
    return this.http
      .put<void>(`${this.baseUrl}/${gameUrlId}/bulk`, { productIds })
      .pipe(catchError(handleError));
  }

  // PATCH: /api/game-url-products/{gameUrlId}/bulk (explicit relation additions/removals)
  bulkUpdate(
    gameUrlId: number,
    addProductIds: readonly number[],
    removeProductIds: readonly number[],
  ): Observable<void> {
    return this.http
      .patch<void>(`${this.baseUrl}/${gameUrlId}/bulk`, { addProductIds, removeProductIds })
      .pipe(catchError(handleError));
  }

  // DELETE: /api/game-url-products/{productId}/{gameUrlId}
  delete(productId: number, gameUrlId: number): Observable<void> {
    return this.http
      .delete<void>(`${this.baseUrl}/${productId}/${gameUrlId}`)
      .pipe(catchError(handleError));
  }

  assignCurrentStock(
    productId: number,
    gameUrlId: number,
    currentStock: number,
  ): Observable<GameUrlProductCurrentStock> {
    return this.http
      .put<GameUrlProductCurrentStock>(
        `${this.inventoryUrl}/${productId}/${gameUrlId}/current-stock`,
        { currentStock },
      )
      .pipe(catchError(handleError));
  }

  incrementCurrentStock(
    productId: number,
    gameUrlId: number,
  ): Observable<GameUrlProductCurrentStock> {
    return this.http
      .patch<GameUrlProductCurrentStock>(
        `${this.inventoryUrl}/${productId}/${gameUrlId}/current-stock/increment`,
        {},
      )
      .pipe(catchError(handleError));
  }

  decrementCurrentStock(
    productId: number,
    gameUrlId: number,
  ): Observable<GameUrlProductCurrentStock> {
    return this.http
      .patch<GameUrlProductCurrentStock>(
        `${this.inventoryUrl}/${productId}/${gameUrlId}/current-stock/decrement`,
        {},
      )
      .pipe(catchError(handleError));
  }

  getCurrentStockHistory(
    productId: number,
    gameUrlId: number,
    page = 1,
    pageSize = 25,
  ): Observable<GameUrlProductStockHistoryPage> {
    return this.http
      .get<GameUrlProductStockHistoryPage>(
        `${this.inventoryUrl}/${productId}/${gameUrlId}/current-stock/history`,
        { params: { page, pageSize } },
      )
      .pipe(catchError(handleError));
  }
}
