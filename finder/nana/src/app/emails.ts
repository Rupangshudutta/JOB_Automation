import { Injectable, inject } from '@angular/core';
import type { Ai } from '../../../src/agents/ai';
import { contactsInPosting, isOwnDomain, type Contact } from '../../../src/agents/contact';
import { emailSubject, wholeEmail, writeEmail } from '../../../src/agents/email';
import { withAnswers } from '../../../src/agents/questions';
import type { ApplicationDetail } from '../../../src/core/applications';
import type { StoredEmail, WrittenEmail } from '../../../src/core/profile-data';
import { emailFile, type Mail } from '../../../src/web/email-file';
import { hunterKey } from '../../../src/web/hunter-key';
import { pdfName, resumePdf } from '../../../src/web/resume-pdf';
import { Board } from './board';
import { describeError } from './describe-error';
import { Gmail } from './gmail';
import { JobsApi } from './jobs-api';
import { ProfileStore } from './profile-store';

/** Nana never writes to the same address twice within this time on its own. */
const REST_DAYS = 30;
const DAY = 86_400_000;

/** Finds the hiring contact of a job, writes the email, and hands it to the person as a Gmail draft or a file. It never sends one. */
@Injectable({ providedIn: 'root' })
export class Emails {
  private readonly api = inject(JobsApi);
  private readonly board = inject(Board);
  private readonly gmail = inject(Gmail);
  private readonly store = inject(ProfileStore);

  /** Looks for an address, and writes the email when there is one. */
  async prepare(job: ApplicationDetail, ai: Ai | null): Promise<StoredEmail> {
    const { contact, foundIn, note } = await this.find(job);
    if (!contact) return this.keep(job, { ...NOTHING, note });
    const earlier = this.earlier(contact.email, job.id);
    const found: StoredEmail = { ...NOTHING, to: contact.email, name: contact.name, foundIn, evidence: contact.evidence, ownDomain: contact.ownDomain, note };
    if (earlier) {
      const day = new Date(earlier.at).toLocaleDateString('en', { day: 'numeric', month: 'long' });
      return this.keep(job, { ...found, note: `Nana wrote to this address on ${day} about "${earlier.title}". It doesn't write to one address twice in ${REST_DAYS} days unless you ask.` });
    }
    return this.write(job, ai, found);
  }

  /** Writes the email to an address that is known. */
  async write(job: ApplicationDetail, ai: Ai | null, found: StoredEmail): Promise<StoredEmail> {
    const profile = this.store.profile();
    if (!profile) throw new Error('Nana does not know your resume yet.');
    const keywords = job.asks?.keywords ?? [];
    const facts = withAnswers(profile.facts, keywords, this.store.answers());
    let note: string | null = null;
    const text = await writeEmail(ai, job, keywords, facts).catch((error: unknown) => {
      note = `Your AI could not write this email: ${describeError(error)}`;
      return writeEmail(null, job, keywords, facts);
    });
    if (!text.byAi) note = `${note ? `${note} ` : ''}It is made of lines from your resume. Please put it in your own words.`;
    return this.keep(job, { ...found, subject: emailSubject(job, facts), body: wholeEmail(text.body, job, found, facts), byAi: text.byAi, note, writtenAt: Date.now(), handedOver: null });
  }

  /** The person typed an address themselves. */
  toTyped(address: string, job: ApplicationDetail): StoredEmail {
    const to = address.trim().toLowerCase();
    return { ...NOTHING, to, foundIn: 'you', evidence: 'You typed this address.', ownDomain: isOwnDomain(to, job.company) };
  }

  async toGmail(job: ApplicationDetail, email: StoredEmail): Promise<void> {
    const token = await this.gmail.allow();
    await this.gmail.makeDraft(token, await this.mail(job, email));
    await this.keep(job, { ...email, handedOver: { at: Date.now(), as: 'gmail' } });
  }

  /** The email as a file that a mail app can open, with the resume in it. */
  async toFile(job: ApplicationDetail, email: StoredEmail): Promise<{ name: string; blob: Blob }> {
    const mail = await this.mail(job, email);
    await this.keep(job, { ...email, handedOver: { at: Date.now(), as: 'file' } });
    return { name: mail.file.name.replace(/\.pdf$/, '.eml'), blob: new Blob([emailFile(mail, { unsent: true })], { type: 'message/rfc822' }) };
  }

  private async mail(job: ApplicationDetail, { to, subject, body }: StoredEmail): Promise<Mail> {
    const contact = this.store.profile()?.facts.contact;
    if (!job.resume || !contact) throw new Error('The resume for this job is not there yet.');
    return { to, subject, body, file: { name: pdfName(contact, job.company, job.title), bytes: await resumePdf(job.resume.content, contact) } };
  }

  /** The posting first, then Hunter.io with the person's key. Never a guess. */
  private async find(job: ApplicationDetail): Promise<{ contact: Contact | null; foundIn: StoredEmail['foundIn']; note: string | null }> {
    const [inPosting] = contactsInPosting(job.description, job.company);
    if (inPosting) return { contact: inPosting, foundIn: 'posting', note: null };
    const key = hunterKey();
    if (!key) return { contact: null, foundIn: null, note: 'The posting names no address for applications.' };
    try {
      const contact = await this.api.findContact(job.company, key);
      return { contact, foundIn: contact && 'hunter', note: contact ? null : 'Neither the posting nor Hunter.io has an address for applications.' };
    } catch (error) {
      return { contact: null, foundIn: null, note: `The posting names no address for applications. ${describeError(error)}` };
    }
  }

  private earlier(to: string, application: string): WrittenEmail | undefined {
    return this.store.emails().find((item) => item.to === to && item.application !== application && item.at > Date.now() - REST_DAYS * DAY);
  }

  private async keep(job: ApplicationDetail, email: StoredEmail): Promise<StoredEmail> {
    await this.api.saveEmail(job.id, email);
    this.store.noteEmail({ application: job.id, to: email.body ? email.to : '', title: job.title, at: email.handedOver?.at ?? email.writtenAt ?? 0 });
    this.board.change(job.id, { emailChecked: true });
    return email;
  }
}

const NOTHING: StoredEmail = { to: '', name: null, foundIn: null, evidence: '', ownDomain: false, subject: '', body: '', byAi: false, note: null, writtenAt: null, handedOver: null };
