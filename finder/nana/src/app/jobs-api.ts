import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { Contact } from '../../../src/agents/contact';
import type { AddJobs, AddResult, ApplicationDetail, ApplicationState, ApplicationSummary, SavedFit } from '../../../src/core/applications';
import type { StoredEmail, StoredForm, StoredKeywords, StoredResume } from '../../../src/core/profile-data';
import { readPasted, type Pasted } from '../../../src/core/pasted';
import { isGoodMatch, withoutFalseApex } from '../../../src/core/score';
import type { SearchResponse, SourceCheck } from '../../../src/core/types';
import { clearFound, loadFound } from '../../../src/web/found';
import { loadSaved, profileFromFields, searchBody } from '../../../src/web/saved';

const BASE = '/api/nana/applications';
/** More than one screen needs, so that openings already in the lists do not leave the search empty. */
const SEARCH_LIMIT = 50;

export interface NewJobs extends AddResult {
  /** Good matches the search found, before leaving out the ones already here. */
  matches: number;
}

/** The only place that knows the addresses of the jobs API. */
@Injectable({ providedIn: 'root' })
export class JobsApi {
  private readonly http = inject(HttpClient);

  async list(): Promise<ApplicationSummary[]> {
    return (await firstValueFrom(this.http.get<{ applications: ApplicationSummary[] }>(BASE))).applications;
  }

  get(id: string): Promise<ApplicationDetail> {
    return firstValueFrom(this.http.get<ApplicationDetail>(`${BASE}/${id}`));
  }

  /** Whether the company's own board still has this job. Null when nobody can tell, also when the question itself fails. */
  async isListed(id: string): Promise<boolean | null> {
    return firstValueFrom(this.http.get<{ listed: boolean | null }>(`${BASE}/${id}/listed`)).then(({ listed }) => listed, () => null);
  }

  move(id: string, from: ApplicationState, to: ApplicationState): Promise<{ state: ApplicationState }> {
    return firstValueFrom(this.http.post<{ state: ApplicationState }>(`${BASE}/${id}/state`, { from, to }));
  }

  saveKeywords(id: string, asks: StoredKeywords): Promise<unknown> {
    return firstValueFrom(this.http.put(`${BASE}/${id}/keywords`, asks));
  }

  saveResume(id: string, resume: StoredResume): Promise<unknown> {
    return firstValueFrom(this.http.put(`${BASE}/${id}/resume`, resume));
  }

  saveForm(id: string, form: StoredForm): Promise<unknown> {
    return firstValueFrom(this.http.put(`${BASE}/${id}/form`, form));
  }

  saveEmail(id: string, email: StoredEmail): Promise<unknown> {
    return firstValueFrom(this.http.put(`${BASE}/${id}/email`, email));
  }

  /** Corrects a job that was matched on a word that only looks like Salesforce's Apex. Null when it is right as it is. */
  async correctFit(job: ApplicationSummary): Promise<SavedFit | null> {
    const saved = loadSaved();
    if (!saved) return null;
    const { mode, text } = saved.search;
    const profile = profileFromFields(saved.fields, saved.draft);
    const check = (description: string) => withoutFalseApex({ ...job, description }, profile, mode === 'auto' ? undefined : text, Date.now());
    // Its skills and title settle it for nearly every job. Only one that is still in doubt has its posting looked at.
    const fit = check('') && check((await this.get(job.id)).description);
    if (!fit) return null;
    const values: SavedFit = { score: fit.score, matched: fit.matchedSkills, missing: fit.missingSkills };
    await firstValueFrom(this.http.put(`${BASE}/${job.id}/fit`, values));
    return values;
  }

  /** Asks Hunter.io for a hiring contact, through our server. */
  async findContact(company: string, key: string): Promise<Contact | null> {
    return (await firstValueFrom(this.http.post<{ contact: Contact | null }>('/api/nana/contacts/find', { company, key }))).contact;
  }

  /** True when Find jobs has a resume or profile saved in this browser. */
  hasProfile(): boolean {
    return loadSaved() !== null;
  }

  /** Has the server ask the one job source that waited longest. */
  checkSource(): Promise<SourceCheck> {
    return firstValueFrom(this.http.post<SourceCheck>('/api/nana/sources/check', {}));
  }

  /** Adds a posting the person pasted. Its score uses the same profile as every other job. */
  addPasted(pasted: Pasted): Promise<{ id: string; added: boolean }> {
    const saved = loadSaved();
    if (!saved) throw new Error('Add your resume on Find jobs first. Nana scores the job with that profile.');
    const { mode, text } = saved.search;
    const job = readPasted(pasted, profileFromFields(saved.fields, saved.draft), mode === 'auto' ? undefined : text, Date.now());
    return firstValueFrom(this.http.post<{ id: string; added: boolean }>(`${BASE}/pasted`, job));
  }

  /** Puts the jobs from the last search on Find jobs in the review list. Null when none wait. */
  async addFound(): Promise<AddResult | null> {
    const found = loadFound();
    if (!found) return null;
    const result = await firstValueFrom(this.http.post<AddResult>(BASE, found));
    clearFound(); // only now, so that a failed try is made again the next time
    return result;
  }

  /** Searches with the profile and choices from Find jobs, and puts the good matches in the review list. */
  async findNew(): Promise<NewJobs> {
    const saved = loadSaved();
    if (!saved) throw new Error('Add your resume on Find jobs first. Nana searches with that profile.');
    const body = { ...searchBody(profileFromFields(saved.fields, saved.draft), saved.search, SEARCH_LIMIT), forNana: true };
    const { matches } = await firstValueFrom(this.http.post<SearchResponse>('/api/search', body));
    const good = matches.filter(isGoodMatch);
    if (!good.length) return { matches: 0, added: 0, known: 0 };
    const jobs: AddJobs['jobs'] = good.map((match) => ({
      id: match.job.id,
      score: match.score,
      matched: match.matchedSkills.slice(0, 40),
      missing: match.missingSkills.slice(0, 40),
    }));
    return { matches: good.length, ...(await firstValueFrom(this.http.post<AddResult>(BASE, { jobs }))) };
  }
}
