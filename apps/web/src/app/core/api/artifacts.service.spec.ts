import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { environment } from '../../../environments/environment';
import {
  isInlineImageMimeType,
  isInlineTextMimeType,
  type Artifact,
  type ArtifactVersion,
} from './artifacts.models';
import { ArtifactsService } from './artifacts.service';

const BASE = `${environment.apiBaseUrl}/artifacts`;

const ARTIFACT: Artifact = {
  id: 'x1',
  projectId: 'p1',
  chatId: null,
  agentId: null,
  title: 'spec.md',
  type: 'document',
  mimeType: 'text/markdown',
  content: '# Spec',
  hasFile: false,
  version: 1,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-01T08:00:00.000Z',
};

const VERSION: ArtifactVersion = {
  id: 'v1',
  artifactId: 'x1',
  version: 1,
  title: 'spec.md',
  type: 'document',
  mimeType: 'text/markdown',
  hasFile: false,
  createdAt: '2026-10-01T08:00:00.000Z',
};

describe('ArtifactsService', () => {
  let service: ArtifactsService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(ArtifactsService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('lists artifacts with query parameters', () => {
    service.list({ type: 'code', search: 'clamp', limit: 20, offset: 0 }).subscribe();

    const req = httpMock.expectOne((r) => r.url === BASE);
    expect(req.request.method).toBe('GET');
    expect(req.request.params.get('type')).toBe('code');
    expect(req.request.params.get('search')).toBe('clamp');
    req.flush({ items: [ARTIFACT], total: 1, limit: 20, offset: 0 });
  });

  it('gets, creates, updates, and deletes an artifact', () => {
    service.get('x1').subscribe();
    const getReq = httpMock.expectOne(`${BASE}/x1`);
    expect(getReq.request.method).toBe('GET');
    getReq.flush(ARTIFACT);

    service
      .create({ title: 'spec.md', type: 'document', content: '# Spec', mimeType: 'text/markdown' })
      .subscribe();
    const postReq = httpMock.expectOne(BASE);
    expect(postReq.request.method).toBe('POST');
    expect(postReq.request.body).toEqual({
      title: 'spec.md',
      type: 'document',
      content: '# Spec',
      mimeType: 'text/markdown',
    });
    postReq.flush(ARTIFACT);

    service.update('x1', { title: 'spec-v2.md', mimeType: null }).subscribe();
    const patchReq = httpMock.expectOne(`${BASE}/x1`);
    expect(patchReq.request.method).toBe('PATCH');
    expect(patchReq.request.body).toEqual({ title: 'spec-v2.md', mimeType: null });
    patchReq.flush({ ...ARTIFACT, title: 'spec-v2.md', mimeType: null, version: 2 });

    service.remove('x1').subscribe();
    const delReq = httpMock.expectOne(`${BASE}/x1`);
    expect(delReq.request.method).toBe('DELETE');
    delReq.flush(null);
  });

  it('builds content URLs, fetches textual content, and uploads multipart files', () => {
    expect(service.contentUrl('x1')).toBe(`${BASE}/x1/content`);
    expect(service.versionContentUrl('x1', 2)).toBe(`${BASE}/x1/versions/2/content`);

    let textResult = '';
    service.fetchTextContent('x1').subscribe((text) => (textResult = text));
    const textReq = httpMock.expectOne(`${BASE}/x1/content`);
    expect(textReq.request.method).toBe('GET');
    expect(textReq.request.responseType).toBe('text');
    textReq.flush('hello');
    expect(textResult).toBe('hello');

    const file = new File(['abc'], 'diagram.png', { type: 'image/png' });
    service.uploadContent('x1', file).subscribe();
    const putReq = httpMock.expectOne(`${BASE}/x1/content`);
    expect(putReq.request.method).toBe('PUT');
    expect(putReq.request.body).toBeInstanceOf(FormData);
    expect((putReq.request.body as FormData).get('file')).toBe(file);
    putReq.flush({ ...ARTIFACT, hasFile: true, content: null, version: 2 });
  });

  it('lists versions, reads a single version, and restores a version', () => {
    service.versions('x1', { limit: 20, offset: 0, sort: 'version', order: 'desc' }).subscribe();
    const listReq = httpMock.expectOne((r) => r.url === `${BASE}/x1/versions`);
    expect(listReq.request.method).toBe('GET');
    expect(listReq.request.params.get('sort')).toBe('version');
    listReq.flush({ items: [VERSION], total: 1, limit: 20, offset: 0 });

    service.getVersion('x1', 1).subscribe();
    const getReq = httpMock.expectOne(`${BASE}/x1/versions/1`);
    expect(getReq.request.method).toBe('GET');
    getReq.flush({ ...VERSION, content: '# Spec' });

    service.restoreVersion('x1', 1).subscribe();
    const restoreReq = httpMock.expectOne(`${BASE}/x1/versions/1/restore`);
    expect(restoreReq.request.method).toBe('POST');
    expect(restoreReq.request.body).toEqual({});
    restoreReq.flush({ ...ARTIFACT, version: 3 });
  });

  it('matches server inline content policy for images and text (excluding SVG and HTML)', () => {
    expect(isInlineImageMimeType('image/png')).toBe(true);
    expect(isInlineImageMimeType('IMAGE/WEBP; charset=binary')).toBe(true);
    expect(isInlineImageMimeType('image/svg+xml')).toBe(false);
    expect(isInlineImageMimeType(null)).toBe(false);

    expect(isInlineTextMimeType('text/markdown; charset=utf-8')).toBe(true);
    expect(isInlineTextMimeType('application/json')).toBe(true);
    expect(isInlineTextMimeType('text/html')).toBe(false);
    expect(isInlineTextMimeType('text/typescript')).toBe(false);
    expect(isInlineTextMimeType('application/pdf')).toBe(false);
  });
});
