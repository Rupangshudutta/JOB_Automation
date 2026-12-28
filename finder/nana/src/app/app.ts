import { ChangeDetectionStrategy, Component, inject, signal, viewChild } from '@angular/core';
import { Account } from './account';
import { GoogleButton } from './google-button';
import { Jobs } from './jobs';
import { ProfileStore } from './profile-store';
import { Resume } from './resume';
import { Setup } from './setup';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GoogleButton, Jobs, Resume],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly account = inject(Account);
  protected readonly setup = inject(Setup);
  protected readonly store = inject(ProfileStore);
  protected readonly confirmDelete = signal(false);
  private readonly resume = viewChild(Resume);

  constructor() {
    void this.account.start();
  }

  /** The saved resume, the answers and the account. */
  protected openDrawer(): void {
    this.confirmDelete.set(false);
    this.resume()?.show();
  }

  protected signOut(): Promise<void> {
    return this.account.signOut();
  }

  protected async deleteAccount(): Promise<void> {
    await this.account.deleteAccount();
    if (this.account.state() === 'signed-out') this.confirmDelete.set(false); // else it failed, and the message says why
  }
}
