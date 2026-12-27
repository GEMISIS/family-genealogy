/* The words scripts/invent-tree.ts makes its invented family from. One name per entry, so that a name that
   turns out to belong to a real family (scripts/check-public.ts) can be taken out by itself. */

export const MALE: readonly string[] = [
  'Aaron', 'Abel', 'Abner', 'Adam', 'Adrian', 'Alan', 'Alban', 'Albert', 'Alden', 'Aldous', 'Alec', 'Alexander', 'Alfred', 'Alistair', 'Allan', 'Alvin', 'Ambrose', 'Amos', 'Anders', 'Andrew',
  'Angus', 'Anselm', 'Anthony', 'Archer', 'Arlo', 'Arthur', 'Asa', 'Asher', 'Aubrey', 'August', 'Austin', 'Avery', 'Barnaby', 'Barrett', 'Bartholomew', 'Basil', 'Beau', 'Benedict',
  'Benjamin', 'Bernard', 'Bertram', 'Blaine', 'Booker', 'Boris', 'Boyd', 'Bradford', 'Bram', 'Brendan', 'Brent', 'Brian', 'Bruce', 'Bruno', 'Bryce', 'Burton', 'Byron', 'Caleb', 'Calvin',
  'Carl', 'Carson', 'Carter', 'Casper', 'Cecil', 'Cedric', 'Christian', 'Clarence', 'Claude', 'Clayton', 'Clement', 'Clifford', 'Clive', 'Clyde', 'Colin', 'Conrad', 'Corbin', 'Cormac', 'Cornelius',
  'Crispin', 'Curtis', 'Cyril', 'Cyrus', 'Dale', 'Damian', 'Daniel', 'Darius', 'Darren', 'David', 'Davis', 'Dean', 'Declan', 'Dennis', 'Derek', 'Desmond', 'Dexter', 'Dillon', 'Dominic', 'Donald',
  'Dorian', 'Douglas', 'Duncan', 'Dustin', 'Dwight', 'Dylan', 'Earl', 'Edgar', 'Edmund', 'Edward', 'Edwin', 'Elbert', 'Eldon', 'Eli', 'Elias', 'Elijah', 'Ellis', 'Elmer', 'Elton',
  'Emanuel', 'Emerson', 'Emery', 'Emil', 'Emmett', 'Enoch', 'Ephraim', 'Erasmus', 'Eric', 'Ernest', 'Errol', 'Ethan', 'Eugene', 'Evan', 'Everett', 'Ezekiel', 'Ezra', 'Fabian', 'Felix', 'Ferdinand',
  'Fergus', 'Finlay', 'Floyd', 'Forrest', 'Francis', 'Franklin', 'Gabriel', 'Gareth', 'Gavin', 'Geoffrey', 'George', 'Gerard', 'Gideon', 'Giles', 'Glenn',
  'Godfrey', 'Gordon', 'Graham', 'Grant', 'Gregory', 'Griffin', 'Grover', 'Gustav', 'Guy', 'Hadley', 'Hal', 'Hamish', 'Hank', 'Harlan', 'Harold', 'Harvey', 'Hayden', 'Heath', 'Hector',
  'Henry', 'Herbert', 'Herman', 'Hezekiah', 'Hiram', 'Holden', 'Homer', 'Horace', 'Howard', 'Hubert', 'Hugh', 'Hugo', 'Humphrey', 'Ian', 'Ignatius', 'Irving', 'Isaac', 'Isaiah', 'Ivan', 'Ivor',
  'Jabez', 'Jack', 'Jacob', 'Jarvis', 'Jasper', 'Jedediah', 'Jeremiah', 'Jerome', 'Jesse', 'Joel', 'Jonah', 'Jonas', 'Jonathan', 'Joseph', 'Joshua', 'Josiah', 'Judson', 'Julian', 'Julius', 'Justin',
  'Keir', 'Keith', 'Kenneth', 'Kent', 'Kieran', 'Lachlan', 'Lambert', 'Lance', 'Laurence', 'Lawson', 'Lazarus', 'Leander', 'Lemuel', 'Leo', 'Leon', 'Leonard', 'Leopold', 'Leroy', 'Leslie',
  'Levi', 'Lewis', 'Lionel', 'Llewellyn', 'Lloyd', 'Lorenzo', 'Lowell', 'Lucas', 'Lucian', 'Luke', 'Luther', 'Lyle', 'Magnus', 'Malachi', 'Malcolm', 'Marcus', 'Marshall', 'Matthew', 'Maurice',
  'Maxwell', 'Micah', 'Michael', 'Miles', 'Milo', 'Milton', 'Morgan', 'Moses', 'Myron', 'Nathan', 'Nathaniel', 'Neil', 'Nicholas', 'Nigel', 'Noah',
  'Noel', 'Norbert', 'Obadiah', 'Octavius', 'Oliver', 'Orson', 'Orville', 'Oscar', 'Osmund', 'Oswald', 'Otis', 'Otto', 'Owen', 'Paul', 'Percival', 'Percy', 'Perry', 'Peter',
  'Philip', 'Phineas', 'Pierce', 'Porter', 'Quentin', 'Rafael', 'Ralph', 'Randall', 'Ransom', 'Raymond', 'Reginald', 'Reuben', 'Rex', 'Rhys', 'Richard', 'Robert', 'Roderick', 'Rodney', 'Roger',
  'Roland', 'Rolf', 'Roman', 'Ronald', 'Rory', 'Roscoe', 'Ross', 'Rowland', 'Roy', 'Rudolph', 'Rufus', 'Rupert', 'Samson', 'Samuel', 'Saul', 'Sawyer', 'Sebastian', 'Seth', 'Seymour',
  'Sheldon', 'Sidney', 'Silas', 'Simeon', 'Simon', 'Solomon', 'Spencer', 'Stephen', 'Sterling', 'Sylvester', 'Tate', 'Tavish', 'Terence', 'Thaddeus', 'Theodore', 'Thomas', 'Tiberius', 'Timothy', 'Tobias',
  'Todd', 'Travis', 'Trevor', 'Tristan', 'Truman', 'Tudor', 'Ulric', 'Uriah', 'Valentine', 'Vernon', 'Vincent', 'Virgil', 'Wade', 'Walden', 'Wallace', 'Walter', 'Ward', 'Warren',
  'Wayland', 'Wendell', 'Wesley', 'Wilbur', 'Wiley', 'Wilfred', 'William', 'Willis', 'Winfield', 'Winston', 'Wolfgang', 'Woodrow', 'Wyatt', 'Xavier', 'York', 'Zachariah', 'Zachary', 'Zane', 'Zebulon',
];

export const FEMALE: readonly string[] = [
  'Abigail', 'Ada', 'Adela', 'Adelaide', 'Adeline', 'Agatha', 'Agnes', 'Aileen', 'Alberta', 'Alice', 'Alicia', 'Alma', 'Almira', 'Althea', 'Amabel', 'Amanda', 'Amelia', 'Amity', 'Amy', 'Anastasia',
  'Andrea', 'Angela', 'Anita', 'Ann', 'Anna', 'Annabel', 'Annette', 'Annis', 'Antonia', 'April', 'Arabella', 'Ariadne', 'Arlene', 'Astrid', 'Audrey', 'Aurelia', 'Aurora', 'Ava', 'Avis',
  'Barbara', 'Beatrice', 'Becky', 'Belinda', 'Bella', 'Berenice', 'Bernadette', 'Bertha', 'Beryl', 'Bess', 'Bethany', 'Beulah', 'Bianca', 'Bonnie', 'Brenda', 'Briar', 'Bridget', 'Britta', 'Bronwen',
  'Camilla', 'Candace', 'Carlotta', 'Carmen', 'Carol', 'Cassandra', 'Catherine', 'Cecilia', 'Celeste', 'Celia', 'Charity', 'Charlotte', 'Chloe', 'Christabel', 'Christina', 'Cicely', 'Clara', 'Clarissa', 'Claudia',
  'Clemence', 'Clementine', 'Cleo', 'Colette', 'Constance', 'Cora', 'Cordelia', 'Corinna', 'Cornelia', 'Cynthia', 'Dahlia', 'Daisy', 'Damaris', 'Daphne', 'Darcy', 'Davina', 'Dawn', 'Deborah', 'Deirdre', 'Delia',
  'Delphine', 'Demelza', 'Denise', 'Diana', 'Dilys', 'Dinah', 'Dolores', 'Dora', 'Dorcas', 'Doreen', 'Dorothea', 'Dorothy', 'Drusilla', 'Edith', 'Edna', 'Edwina', 'Effie', 'Eileen', 'Elaine', 'Eleanor',
  'Elfrida', 'Eliza', 'Elizabeth', 'Ella', 'Ellen', 'Elodie', 'Eloise', 'Elsa', 'Elsie', 'Elspeth', 'Elvira', 'Emeline', 'Emily', 'Emma', 'Enid', 'Erica', 'Ernestine', 'Esme', 'Esther', 'Ethel',
  'Etta', 'Eudora', 'Eugenia', 'Eunice', 'Euphemia', 'Eva', 'Evangeline', 'Evelyn', 'Faith', 'Fanny', 'Faye', 'Felicity', 'Fern', 'Fidelia', 'Fiona', 'Flora', 'Frances', 'Freda', 'Freya',
  'Gabrielle', 'Gail', 'Gemma', 'Genevieve', 'Georgia', 'Geraldine', 'Gertrude', 'Gillian', 'Gladys', 'Glenda', 'Gloria', 'Grace', 'Greta', 'Gretchen', 'Griselda', 'Guinevere', 'Gwendolyn', 'Hadassah', 'Hannah', 'Harriet',
  'Hattie', 'Hazel', 'Heather', 'Hedda', 'Helen', 'Helena', 'Henrietta', 'Hepzibah', 'Hermione', 'Hester', 'Hilary', 'Hilda', 'Holly', 'Honor', 'Hope', 'Hortense', 'Ida', 'Imogen', 'Ina', 'Ines',
  'Ingrid', 'Irene', 'Iris', 'Isabel', 'Isadora', 'Isla', 'Ivy', 'Jacqueline', 'Jane', 'Janet', 'Janice', 'Jean', 'Jemima', 'Jenny', 'Jessamine', 'Jessica', 'Jillian', 'Joan', 'Joanna', 'Jocelyn',
  'Johanna', 'Joy', 'Joyce', 'Juanita', 'Judith', 'Julia', 'Juliana', 'June', 'Justine', 'Karen', 'Katherine', 'Kathleen', 'Keziah', 'Kitty', 'Laetitia', 'Lana', 'Larissa', 'Laura', 'Laurel',
  'Lavinia', 'Leah', 'Leda', 'Lena', 'Lenora', 'Leonie', 'Leonora', 'Letty', 'Lilian', 'Lilith', 'Lillian', 'Lily', 'Linnea', 'Livia', 'Lois', 'Lola', 'Lorena', 'Loretta', 'Lorna', 'Lottie',
  'Louise', 'Lucinda', 'Lucretia', 'Lucy', 'Luella', 'Lydia', 'Lynette', 'Mabel', 'Madeleine', 'Mae', 'Magdalene', 'Maisie', 'Malvina', 'Marcella', 'Margaret', 'Margery', 'Margot', 'Maria', 'Marian',
  'Marietta', 'Marigold', 'Marina', 'Marjorie', 'Marlene', 'Martha', 'Martina', 'Mary', 'Mathilda', 'Maud', 'Maureen', 'Mavis', 'Maxine', 'May', 'Mehetabel', 'Melinda', 'Melissa', 'Mercy', 'Meredith',
  'Merle', 'Mildred', 'Millicent', 'Minerva', 'Minnie', 'Mirabel', 'Miranda', 'Miriam', 'Modesty', 'Moira', 'Mona', 'Monica', 'Morwenna', 'Muriel', 'Myra', 'Myrtle', 'Nadia', 'Nancy', 'Naomi', 'Natalie',
  'Nell', 'Nerissa', 'Nessa', 'Nettie', 'Nina', 'Noelle', 'Nola', 'Nora', 'Norma', 'Octavia', 'Odette', 'Olga', 'Olive', 'Olivia', 'Olwen', 'Opal', 'Ophelia', 'Oriel', 'Orla', 'Ottilie',
  'Pamela', 'Pandora', 'Patience', 'Patricia', 'Paula', 'Pauline', 'Pearl', 'Peggy', 'Penelope', 'Perpetua', 'Petra', 'Philippa', 'Phoebe', 'Phyllis', 'Polly', 'Poppy', 'Portia', 'Primrose', 'Priscilla', 'Prudence',
  'Queenie', 'Rachel', 'Ramona', 'Rebecca', 'Regina', 'Rena', 'Renata', 'Rhoda', 'Rhona', 'Roberta', 'Robin', 'Rosa', 'Rosalie', 'Rosalind', 'Rosamund', 'Rose', 'Rosemary', 'Rowena', 'Roxana', 'Ruby',
  'Ruth', 'Sabina', 'Sabrina', 'Sadie', 'Salome', 'Samantha', 'Sapphira', 'Sarah', 'Selina', 'Seraphina', 'Serena', 'Shirley', 'Sibyl', 'Sidonie', 'Signe', 'Silvia', 'Sophia', 'Sophronia', 'Stella', 'Susan',
  'Susannah', 'Suzette', 'Sylvia', 'Tabitha', 'Talitha', 'Tamar', 'Tamsin', 'Tanith', 'Temperance', 'Tess', 'Thea', 'Theda', 'Theodora', 'Theresa', 'Thirza', 'Thomasin', 'Thora', 'Tilda', 'Tryphena', 'Ula',
  'Una', 'Ursula', 'Valentina', 'Valerie', 'Vanessa', 'Velma', 'Vera', 'Verity', 'Verna', 'Veronica', 'Vesta', 'Victoria', 'Vida', 'Vilma', 'Viola', 'Violet', 'Virginia', 'Vivian', 'Wanda', 'Wendy',
  'Wilhelmina', 'Willa', 'Winifred', 'Winona', 'Xanthe', 'Yolanda', 'Yvette', 'Yvonne', 'Zara', 'Zelda', 'Zelie', 'Zenobia', 'Zillah', 'Zinnia', 'Zita', 'Zoe',
];

export const SURNAMES: readonly string[] = [
  'Abbotsley', 'Ackermere', 'Alderby', 'Aldwinter', 'Allerthorpe', 'Amberlin', 'Ansgrove', 'Applegarth', 'Arbourne', 'Ardenwell', 'Arkwell', 'Ashcombe', 'Ashdown', 'Aspinall', 'Atherby', 'Averill', 'Aylesworth', 'Babbage', 'Badgerow', 'Bainbrook',
  'Balderson', 'Bampfield', 'Barkridge', 'Barnacle', 'Barrowby', 'Bartlemay', 'Bassingham', 'Batherwick', 'Beckwith', 'Beechey', 'Bellamont', 'Belltower', 'Benmore', 'Berrycloth', 'Bettany', 'Bickerstaff', 'Billingsgate', 'Birchall', 'Birkwhistle', 'Bishopric',
  'Blackiston', 'Blakemore', 'Blanchflower', 'Blenkinsop', 'Bletchford', 'Blomquist', 'Bluestead', 'Boddington', 'Bolderstone', 'Bonnyface', 'Boothroyd', 'Borrowdale', 'Bosworthy', 'Bottomley', 'Bowerbank', 'Brackenridge', 'Bradwardine', 'Braithwell', 'Brambleby', 'Brandreth',
  'Brassington', 'Brayshaw', 'Breckenfold', 'Brentnall', 'Briarcliff', 'Brickenden', 'Bridgewood', 'Brimblecombe', 'Brindlecroft', 'Brockhurst', 'Bromage', 'Brookbanks', 'Broomfield', 'Brotherton', 'Brownsword', 'Buckthorne', 'Bulstrode', 'Bunting', 'Burbidge', 'Burdock',
  'Burnaby', 'Burrowes', 'Buttermere', 'Cadwallow', 'Caldecott', 'Callowhill', 'Camberley', 'Candlish', 'Cantrell', 'Carberry', 'Cardew', 'Carlingford', 'Carrowmore', 'Castellow', 'Catchpole', 'Catterall', 'Cawthorne', 'Chadderton', 'Chaffinch', 'Chalcroft',
  'Chandlery', 'Charlesworth', 'Cheeseright', 'Chetwynd', 'Chilcote', 'Chillingworth', 'Chisholme', 'Cinderby', 'Clapperton', 'Claverley', 'Claypole', 'Cleverdon', 'Cliffe', 'Clutterbuck', 'Coalbrook', 'Cobbledick', 'Cockshaw', 'Coldicott', 
  'Colthurst', 'Comberbatch', 'Coniston', 'Copperwheat', 'Corderoy', 'Cornthwaite', 'Cotterill', 'Coverdale', 'Cowlishaw', 'Cragg', 'Cranbourne', 'Crawshaw', 'Creswick', 'Crimsworth', 'Crispwell', 'Crockford', 'Cromarty', 'Crossthwaite', 'Crowfoot',
  'Cullimore', 'Cumberworth', 'Curlew', 'Cuthbertson', 'Dalloway', 'Dampier', 'Danvers', 'Darbyshire', 'Darkwater', 'Dashwood', 'Davenhill', 'Dawlish', 'Deakins', 'Deerhurst', 'Dellamere', 'Dempster', 'Denholm', 'Devenish', 'Dewsnap', 'Dimmock',
  'Dingleby', 'Dinsdale', 'Ditchburn', 'Dobbins', 'Dockerill', 'Dolphin', 'Dorrington', 'Dovecote', 'Dowsett', 'Draycott', 'Dredge', 'Drinkwater', 'Drybrook', 'Duckering', 'Dunderdale', 'Dunnock', 'Dyble', 'Eagleton', 'Earnshaw',
  'Eastaway', 'Eccleshall', 'Edgecombe', 'Elmsley', 'Elphick', 'Embleton', 'Emmerson', 'Entwistle', 'Esplin', 'Everdale', 'Eversfield', 'Fairbrass', 'Fairclough', 'Fairweather', 'Fallowfield', 'Fanshawe', 'Farrowdene', 'Fawcett',
  'Featherby', 'Fellgate', 'Fennimore', 'Fernyhough', 'Fettiplace', 'Fiddaman', 'Fieldhouse', 'Finchley', 'Fishwick', 'Flaxman', 'Fleetwood', 'Flintham', 'Flowerdew', 'Foakes', 'Fordingley', 'Fothergill', 'Foxcroft', 'Frampton', 'Freshwater', 'Frobisher',
  'Frostick', 'Fulbrook', 'Furzeland', 'Gadsby', 'Gainsford', 'Gallowglass', 'Gammage', 'Garbutt', 'Garlick', 'Garrowby', 'Gascoyne', 'Gatenby', 'Gathercole', 'Gaunt', 'Gedling', 'Gillingwater', 'Gimson', 'Gladwin', 'Glaisher', 'Glenister',
  'Goldsborough', 'Goodacre', 'Goodenough', 'Gorringe', 'Gosling', 'Gotobed', 'Gowland', 'Grasswell', 'Gratton', 'Greatorex', 'Greenhalgh', 'Gresham', 'Greystock', 'Grimsdale', 'Grindrod', 'Grosvale', 'Gumbrell', 'Gunnell', 'Hackforth', 'Haddow',
  'Hadfield', 'Haggerston', 'Hainsworth', 'Halloran', 'Halstead', 'Hambledon', 'Hammersley', 'Hanbury', 'Hannaford', 'Harbottle', 'Hardcastle', 'Harrowgate', 'Hartshorne', 'Harwood', 'Haselgrove', 'Hatherell', 'Havelock', 'Haverstock', 'Hawkridge', 'Hawtrey',
  'Haythorne', 'Hazeldine', 'Heathcote', 'Hebblethwaite', 'Heckford', 'Hedgecock', 'Hemsworth', 'Henshaw', 'Hepworth', 'Heronshaw', 'Hetherington', 'Hibberd', 'Hickinbotham', 'Higginbottom', 'Hillcoat', 'Hindmarsh', 'Hinxman', 'Hirondel', 'Hobday', 'Hockaday',
  'Hodgkiss', 'Holbrooke', 'Hollingsworth', 'Hollowbread', 'Holroyd', 'Honeyball', 'Honeysett', 'Hopwood', 'Hornblower', 'Horsfall', 'Hotchkin', 'Houlbrook', 'Hovell', 'Howgego', 'Hubbleday', 'Huckstep', 'Huddart', 'Hullcoop', 'Humberstone', 'Hurlstone',
  'Huxtable', 'Ibbotson', 'Iddon', 'Illingworth', 'Ingledew', 'Inkpen', 'Ironmonger', 'Isherwood', 'Ivatt', 'Jaggard', 'Jellicoe', 'Jessop', 'Jewkes', 'Jinks', 'Jobling', 'Jolliffe', 'Jowett', 'Joyner', 'Juniper', 'Kearsley',
  'Keasley', 'Kellaway', 'Kempthorne', 'Kenderdine', 'Kenworthy', 'Kettlewell', 'Keynsham', 'Kidderby', 'Killingbeck', 'Kilner', 'Kingscote', 'Kinsella', 'Kirkbride', 'Kitching', 'Knapton', 'Knatchbull', 'Knevett', 'Knightbridge', 'Lacewing', 'Ladbrook',
  'Lamplough', 'Lanchester', 'Langridge', 'Larkcom', 'Latchford', 'Lathbury', 'Lavender', 'Leadbeater', 'Leatherbarrow', 'Ledsham', 'Leggatt', 'Lenthall', 'Letchworth', 'Lidgate', 'Lightfoot', 'Lillycrop', 'Limbrick', 'Linacre', 'Lindopp', 'Linthwaite',
  'Littlejohns', 'Loader', 'Lockridge', 'Lockyear', 'Longbottom', 'Longstaff', 'Loosemore', 'Lovegrove', 'Loxley', 'Luckhurst', 'Lumb', 'Lushington', 'Lyddon', 'Maberly', 'Mackrell', 'Maidment', 'Mainprize', 'Makepeace', 'Mallinson', 'Malthouse',
  'Manktelow', 'Mapplebeck', 'Marchbank', 'Markwell', 'Marlborne', 'Marsdon', 'Martindale', 'Maslen', 'Mattingly', 'Mawer', 'Mayhew', 'Meadowcroft', 'Medlicott', 'Meggitt', 'Mellowship', 'Merriweather', 'Metcalfe', 'Middlemiss', 'Milbank',
  'Millichamp', 'Minchin', 'Mitchelmore', 'Mobberley', 'Mockridge', 'Molyneux', 'Moorhouse', 'Mossop', 'Mountjoy', 'Muddiman', 'Mugford', 'Mullender', 'Mumford', 'Musgrave', 'Mustard', 'Myerscough', 'Nancollas', 'Nethercott', 'Nettleship', 'Newbiggin',
  'Nightingale', 'Nockolds', 'Northway', 'Nunweek', 'Nuttall', 'Oakeshott', 'Oakhanger', 'Oddie', 'Ogilthorpe', 'Oldacre', 'Oldroyd', 'Ollerenshaw', 'Onslow', 'Orchardson', 'Orpwood', 'Osbaldeston', 'Otterburn', 'Ottley', 'Ovenden', 'Oxenham',
];

/* town names are a first half and a second half, joined */
export const TOWN_STARTS: readonly string[] = [
  'Alder', 'Amber', 'Apple', 'Ash', 'Barley', 'Beacon', 'Beech', 'Birch', 'Bram', 'Bright', 'Broom', 'Cedar', 'Cinder', 'Clover', 'Copper', 'Crane', 'Crow', 'Elder', 'Elm',
  'Ember', 'Fallow', 'Fern', 'Flint', 'Fox', 'Gorse', 'Gull', 'Hare', 'Hazel', 'Heron', 'Holly', 'Juniper', 'Kestrel', 'Lantern', 'Lark', 'Linden', 'Marten', 'Merrow', 'Mist', 'Moss',
  'Nettle', 'Otter', 'Pebble', 'Plover', 'Quill', 'Rain', 'Raven', 'Reed', 'Rook', 'Rowan', 'Rush', 'Saffron', 'Slate', 'Sorrel', 'Sparrow', 'Teasel', 'Thistle', 'Thorn', 'Willow', 'Wren',
];
export const TOWN_ENDS: readonly string[] = [
  'low', 'mere', 'wick', 'stead', 'ford', 'holt', 'by', 'combe', 'dale', 'field', 'gate', 'haven', 'hurst', 'ley', 'march', 'moor', 'port', 'shaw', 'thorpe', 'well',
];
