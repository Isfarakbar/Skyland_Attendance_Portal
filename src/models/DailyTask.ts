import mongoose, { Schema, Document, Model } from 'mongoose';

export type TaskStatus = 'COMPLETED' | 'IN_PROGRESS' | 'BLOCKED';

export interface IDailyTask extends Document {
  user: mongoose.Types.ObjectId;
  date: string; // "YYYY-MM-DD"
  title: string;
  description: string;
  status: TaskStatus;
  hoursSpent?: number;
  blockers?: string;
  /** One end-of-day report per user per date, submitted at check-out */
  isDayReport: boolean;
  sheetSyncedAt?: Date | null;
  sheetSyncError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const DailyTaskSchema = new Schema<IDailyTask>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    date: { type: String, required: true, index: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    status: {
      type: String,
      enum: ['COMPLETED', 'IN_PROGRESS', 'BLOCKED'],
      default: 'COMPLETED',
      index: true,
    },
    hoursSpent: { type: Number, default: 0 },
    blockers: { type: String, default: '', trim: true },
    isDayReport: { type: Boolean, default: false },
    sheetSyncedAt: { type: Date, default: null },
    sheetSyncError: { type: String, default: null },
  },
  {
    timestamps: true,
  }
);

// Compound index for querying a user's tasks by date
DailyTaskSchema.index({ user: 1, date: -1 });
// Only one day report per employee per date
DailyTaskSchema.index({ user: 1, date: 1 }, { unique: true, partialFilterExpression: { isDayReport: true } });

export const DailyTask: Model<IDailyTask> =
  mongoose.models.DailyTask || mongoose.model<IDailyTask>('DailyTask', DailyTaskSchema);

export default DailyTask;
