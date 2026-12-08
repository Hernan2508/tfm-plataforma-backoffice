import { UiIcon, type IconName } from "./UiIcon";
import "./SectionHeading.css";
export function SectionHeading({
  icon,
  title,
  detail,
}: {
  icon: IconName;
  title: string;
  detail?: string;
}) {
  return (
    <div className="section-heading">
      <span className="section-heading-icon">
        <UiIcon name={icon} />
      </span>
      <div>
        <h2>{title}</h2>
        {detail && <p>{detail}</p>}
      </div>
    </div>
  );
}
