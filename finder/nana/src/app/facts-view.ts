import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { FactStore } from '../../../src/agents/facts';

/** Everything Nana read from the resume, for the person to check. */
@Component({
  selector: 'app-facts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './form.css',
  template: `
    @let all = facts();
    @if (all.headline) {
      <p>{{ all.headline }}</p>
    }
    @if (all.summary) {
      <p>{{ all.summary }}</p>
    }
    @for (group of all.skillGroups; track $index) {
      <p>{{ group.category || 'Skills' }}: {{ group.skills.join(', ') }}</p>
    }
    @for (entry of all.entries; track entry.id) {
      <div class="entry">
        <strong>{{ line(entry.title, entry.organization) }}</strong>
        <div class="muted">{{ line(entry.dates, entry.location) }}</div>
        @for (group of entry.groups; track group.id) {
          @if (group.name) {
            <div>{{ line(group.name, group.subtitle) }}</div>
          }
          <ul>
            @for (bullet of group.bullets; track bullet.id) {
              <li>{{ bullet.text }}</li>
            }
          </ul>
        }
      </div>
    }
    @for (item of all.education; track $index) {
      <p>{{ line(item.degree, item.institution, item.dates) }}</p>
    }
    @if (all.certifications.length) {
      <p>Certifications: {{ all.certifications.join(', ') }}</p>
    }
  `,
})
export class FactsView {
  readonly facts = input.required<FactStore>();

  protected line(...parts: (string | null)[]): string {
    return parts.filter(Boolean).join(', ');
  }
}
