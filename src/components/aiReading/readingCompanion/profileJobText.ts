// 书籍档案任务进度的显示文案（全书标签与导读页共用）
import type { ProfileJobState } from "../../../utils/aiReading/bookProfileService";
import { errorText } from "../chapterCompanion/component";

export const profileJobText = (t: (key: string) => string, job: ProfileJobState) => {
  switch (job.phase) {
    case "identify":
      return t("Recognizing this book...");
    case "profile":
      return job.parts > 1
        ? `${t("Writing the book profile...")} ${job.part}/${job.parts}`
        : t("Writing the book profile...");
    case "cancelled":
      return t("Stopped");
    case "error":
      return errorText(t, job.error);
    default:
      return t("Done");
  }
};
