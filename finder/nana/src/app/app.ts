import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Account } from './account';
import { GoogleButton } from './google-button';
import { Jobs } from './jobs';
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
  protected readonly showAccount = signal(false);
  protected readonly confirmDelete = signal(false);

  constructor() {
    void this.account.start();
  }

  protected toggleAccount(): void {
    this.confirmDelete.set(false);
    this.showAccount.update((shown) => !shown);
  }

  protected async signOut(): Promise<void> {
    await this.account.signOut();
    this.showAccount.set(false);
  }

  protected async deleteAccount(): Promise<void> {
    await this.account.deleteAccount();
    if (this.account.state() !== 'signed-out') return; // it failed, and the message says why
    this.confirmDelete.set(false);
    this.showAccount.set(false);
  }
}
