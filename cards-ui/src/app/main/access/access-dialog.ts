import { DatePipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatTabsModule } from '@angular/material/tabs';
import { AuthService } from '../../auth/auth.service';
import { APP_DISPLAY_NAME } from '../app-name';
import { AccessService, Person } from './access.service';

/** A change that needs a second click to confirm, because it deletes an account or takes away admin rights. */
type Pending = { action: 'reject' | 'remove' | 'unadmin'; username: string };

/**
 * An admin's access page: approve or reject requests, make or unmake admins, remove people. The
 * emails to admins link here (https://<host>/?access).
 */
@Component({
  selector: 'app-access-dialog',
  imports: [DatePipe, MatButtonModule, MatDialogModule, MatIconModule, MatTabsModule],
  templateUrl: './access-dialog.html',
  styleUrl: './access-dialog.scss',
})
export class AccessDialogComponent implements OnInit {
  protected readonly appName = APP_DISPLAY_NAME;
  protected readonly access = inject(AccessService);
  protected readonly auth = inject(AuthService);
  protected readonly confirming = signal<Pending | null>(null);

  ngOnInit(): void {
    void this.access.load();
  }

  protected name(person: Person): string {
    return person.firstName ? `${person.firstName} (${person.email})` : (person.email ?? person.username);
  }

  protected isMe(person: Person): boolean {
    return (person.email ?? '').toLowerCase() === this.auth.email().toLowerCase();
  }

  protected isConfirming(action: Pending['action'], person: Person): boolean {
    const pending = this.confirming();
    return pending?.action === action && pending.username === person.username;
  }

  /** Runs a change on the second click; the first only asks. */
  protected async confirm(action: Pending['action'], person: Person): Promise<void> {
    if (!this.isConfirming(action, person)) {
      this.confirming.set({ action, username: person.username });
      return;
    }
    this.confirming.set(null);
    if (action === 'reject') await this.access.reject(person);
    else if (action === 'remove') await this.access.remove(person);
    else await this.access.setAdmin(person, false);
  }

  protected approve(person: Person): void {
    this.confirming.set(null);
    void this.access.approve(person);
  }

  protected makeAdmin(person: Person): void {
    this.confirming.set(null);
    void this.access.setAdmin(person, true);
  }
}
