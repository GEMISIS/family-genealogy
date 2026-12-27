/* What the editor's dialogs call the thing being written: a story of the Stories section, or the life story of a
   person's page. Everything else they say is the same for both (story-desk.ts, story-sourcing.ts, story-pictures.ts). */
export interface Wording {
  /** "Add it to the story", "In this life story" */
  it: 'story' | 'life story';
  /** a source may also stand for the whole of it, without a number ("Also drawn on") */
  whole: boolean;
  /** what becomes of a new picture, and of a new source, once it is saved or sent */
  newPicture: string;
  newSource: string;
  /** over the sources offered first */
  near: string;
}

export const storyWording = (admin: boolean): Wording => ({
  it: 'story', whole: true, near: 'From the pages of the people in this story',
  newPicture: admin ? 'It is added to the family’s photos when you save the story.' : 'It goes to the administrators with your story. The family sees it, here and among the photos, once the story is approved.',
  newSource: admin ? 'It joins the family record when you save the story.' : 'It goes to the administrators with your story, and joins the family record when the story is approved.',
});
/** `atOnce`: a change of the words alone shows as soon as it is saved (a new picture never does, but for an administrator). */
export const lifeWording = (admin: boolean, atOnce: boolean): Wording => ({
  it: 'life story', whole: false, near: 'From this page and the pages of the people in this life story',
  newPicture: admin ? 'It is added to the family’s photos when you save the life story.' : 'Pictures are looked at by an administrator first. The family sees it, here and among the photos, once your change is approved.',
  newSource: admin || atOnce ? 'It joins the family record when you save the life story.' : 'It goes along with your change, and joins the family record when the change is approved.',
});
