import type { CategoryIconKey } from "@/lib/data";
import { useCategories } from "@/lib/categories-store";
import { BagIcon, BoltIcon, BookIcon, BriefcaseIcon, CarIcon, CoffeeIcon, DotsIcon, FilmIcon, GiftIcon, HeartIcon, HomeIcon, IncomeIcon, PlaneIcon } from "../app-icons";

/** One of the icons you can pick for a category. */
export function IconByKey({ icon, className }: { icon: CategoryIconKey | string; className?: string }) {
  switch (icon) {
    case "coffee":
      return <CoffeeIcon className={className} />;
    case "bag":
      return <BagIcon className={className} />;
    case "car":
      return <CarIcon className={className} />;
    case "home":
      return <HomeIcon className={className} />;
    case "bolt":
      return <BoltIcon className={className} />;
    case "heart":
      return <HeartIcon className={className} />;
    case "book":
      return <BookIcon className={className} />;
    case "film":
      return <FilmIcon className={className} />;
    case "gift":
      return <GiftIcon className={className} />;
    case "plane":
      return <PlaneIcon className={className} />;
    case "briefcase":
      return <BriefcaseIcon className={className} />;
    case "income":
      return <IncomeIcon className={className} />;
    default:
      return <DotsIcon className={className} />;
  }
}

/** The icon chosen for a category id (a neutral dots icon if the category is unknown). */
export function CategoryIcon({ category, className }: { category: string; className?: string }) {
  const { byId } = useCategories();
  return <IconByKey icon={byId(category)?.icon ?? "dots"} className={className} />;
}
