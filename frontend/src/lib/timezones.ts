import { deviceTimeZone } from './app-tz';
import { isRuBuild } from './region';
/**
 * Список часовых поясов для выбора — как в системных настройках: «(UTC+03:00) Москва».
 *
 * Список не хранится в коде, а строится браузером: `Intl.supportedValuesOf('timeZone')`
 * знает все пояса и, что важнее, их актуальные правила. Табличка из четырёхсот строк
 * устарела бы при первом же переносе перевода часов — а это уже случалось и с Россией,
 * и с Европой, и правили бы мы её вручную и с опозданием.
 *
 * Смещение считаем на текущий момент: летом и зимой у половины поясов оно разное,
 * и человек должен видеть то, которое действует сейчас.
 */

/** Русские названия городов. Чего здесь нет — русское имя пояса от браузера с городом в скобках. */
const RU_NAMES: Record<string, string> = {
  'Europe/Kaliningrad': 'Калининград',
  'Europe/Moscow': 'Москва, Санкт-Петербург',
  'Europe/Samara': 'Самара, Ижевск',
  'Europe/Volgograd': 'Волгоград',
  'Europe/Saratov': 'Саратов',
  'Europe/Astrakhan': 'Астрахань',
  'Europe/Kirov': 'Киров',
  'Europe/Ulyanovsk': 'Ульяновск',
  'Asia/Yekaterinburg': 'Екатеринбург',
  'Asia/Omsk': 'Омск',
  'Asia/Novosibirsk': 'Новосибирск',
  'Asia/Barnaul': 'Барнаул',
  'Asia/Tomsk': 'Томск',
  'Asia/Krasnoyarsk': 'Красноярск',
  'Asia/Novokuznetsk': 'Новокузнецк',
  'Asia/Irkutsk': 'Иркутск',
  'Asia/Yakutsk': 'Якутск',
  'Asia/Chita': 'Чита',
  'Asia/Khandyga': 'Хандыга',
  'Asia/Vladivostok': 'Владивосток',
  'Asia/Ust-Nera': 'Усть-Нера',
  'Asia/Magadan': 'Магадан',
  'Asia/Sakhalin': 'Южно-Сахалинск',
  'Asia/Srednekolymsk': 'Среднеколымск',
  'Asia/Kamchatka': 'Петропавловск-Камчатский',
  'Asia/Anadyr': 'Анадырь',
  'Europe/Minsk': 'Минск',
  'Europe/Kyiv': 'Киев',
  'Asia/Almaty': 'Алматы',
  'Asia/Aqtobe': 'Актобе',
  'Asia/Tashkent': 'Ташкент',
  'Asia/Tbilisi': 'Тбилиси',
  'Asia/Yerevan': 'Ереван',
  'Asia/Baku': 'Баку',
  'Asia/Bishkek': 'Бишкек',
  'Asia/Dushanbe': 'Душанбе',
  'Asia/Ashgabat': 'Ашхабад',
  'Europe/Chisinau': 'Кишинёв',
  UTC: 'UTC',
  // #5494 п. 3: города мира по-русски — «Берлин» находится поиском
  'Europe/London': 'Лондон',
  'Europe/Dublin': 'Дублин',
  'Europe/Lisbon': 'Лиссабон',
  'Europe/Madrid': 'Мадрид',
  'Europe/Paris': 'Париж',
  'Europe/Berlin': 'Берлин',
  'Europe/Busingen': 'Бюзинген',
  'Europe/Rome': 'Рим',
  'Europe/Vienna': 'Вена',
  'Europe/Prague': 'Прага',
  'Europe/Warsaw': 'Варшава',
  'Europe/Budapest': 'Будапешт',
  'Europe/Bratislava': 'Братислава',
  'Europe/Ljubljana': 'Любляна',
  'Europe/Zagreb': 'Загреб',
  'Europe/Belgrade': 'Белград',
  'Europe/Sarajevo': 'Сараево',
  'Europe/Skopje': 'Скопье',
  'Europe/Podgorica': 'Подгорица',
  'Europe/Tirane': 'Тирана',
  'Europe/Athens': 'Афины',
  'Europe/Sofia': 'София',
  'Europe/Bucharest': 'Бухарест',
  'Europe/Istanbul': 'Стамбул',
  'Europe/Helsinki': 'Хельсинки',
  'Europe/Tallinn': 'Таллин',
  'Europe/Riga': 'Рига',
  'Europe/Vilnius': 'Вильнюс',
  'Europe/Stockholm': 'Стокгольм',
  'Europe/Oslo': 'Осло',
  'Europe/Copenhagen': 'Копенгаген',
  'Europe/Amsterdam': 'Амстердам',
  'Europe/Brussels': 'Брюссель',
  'Europe/Luxembourg': 'Люксембург',
  'Europe/Zurich': 'Цюрих',
  'Europe/Monaco': 'Монако',
  'Europe/Vaduz': 'Вадуц',
  'Europe/San_Marino': 'Сан-Марино',
  'Europe/Vatican': 'Ватикан',
  'Europe/Andorra': 'Андорра',
  'Europe/Malta': 'Мальта',
  'Europe/Gibraltar': 'Гибралтар',
  'Europe/Guernsey': 'Гернси',
  'Europe/Jersey': 'Джерси',
  'Europe/Isle_of_Man': 'Остров Мэн',
  'Europe/Mariehamn': 'Мариехамн',
  'Europe/Simferopol': 'Симферополь',
  'Europe/Kiev': 'Киев',
  'Arctic/Longyearbyen': 'Лонгйир',
  'Atlantic/Reykjavik': 'Рейкьявик',
  'Atlantic/Canary': 'Канарские острова',
  'Atlantic/Madeira': 'Мадейра',
  'Atlantic/Azores': 'Азорские острова',
  'Atlantic/Cape_Verde': 'Кабо-Верде',
  'Atlantic/Bermuda': 'Бермуды',
  'Asia/Nicosia': 'Никосия',
  'Asia/Famagusta': 'Фамагуста',
  'Asia/Dubai': 'Дубай',
  'Asia/Muscat': 'Маскат',
  'Asia/Riyadh': 'Эр-Рияд',
  'Asia/Kuwait': 'Кувейт',
  'Asia/Qatar': 'Катар',
  'Asia/Bahrain': 'Бахрейн',
  'Asia/Baghdad': 'Багдад',
  'Asia/Tehran': 'Тегеран',
  'Asia/Jerusalem': 'Иерусалим, Тель-Авив',
  'Asia/Beirut': 'Бейрут',
  'Asia/Amman': 'Амман',
  'Asia/Damascus': 'Дамаск',
  'Asia/Gaza': 'Газа',
  'Asia/Hebron': 'Хеврон',
  'Asia/Aden': 'Аден',
  'Asia/Kabul': 'Кабул',
  'Asia/Karachi': 'Карачи',
  'Asia/Kolkata': 'Дели, Калькутта',
  'Asia/Calcutta': 'Дели, Калькутта',
  'Asia/Colombo': 'Коломбо',
  'Asia/Kathmandu': 'Катманду',
  'Asia/Katmandu': 'Катманду',
  'Asia/Dhaka': 'Дакка',
  'Asia/Thimphu': 'Тхимпху',
  'Asia/Yangon': 'Янгон',
  'Asia/Rangoon': 'Янгон',
  'Asia/Bangkok': 'Бангкок',
  'Asia/Phnom_Penh': 'Пномпень',
  'Asia/Vientiane': 'Вьентьян',
  'Asia/Ho_Chi_Minh': 'Хошимин',
  'Asia/Saigon': 'Хошимин',
  'Asia/Jakarta': 'Джакарта',
  'Asia/Pontianak': 'Понтианак',
  'Asia/Makassar': 'Макасар, Бали',
  'Asia/Jayapura': 'Джаяпура',
  'Asia/Singapore': 'Сингапур',
  'Asia/Kuala_Lumpur': 'Куала-Лумпур',
  'Asia/Kuching': 'Кучинг',
  'Asia/Brunei': 'Бруней',
  'Asia/Manila': 'Манила',
  'Asia/Hong_Kong': 'Гонконг',
  'Asia/Macau': 'Макао',
  'Asia/Shanghai': 'Шанхай, Пекин',
  'Asia/Urumqi': 'Урумчи',
  'Asia/Taipei': 'Тайбэй',
  'Asia/Seoul': 'Сеул',
  'Asia/Pyongyang': 'Пхеньян',
  'Asia/Tokyo': 'Токио',
  'Asia/Ulaanbaatar': 'Улан-Батор',
  'Asia/Hovd': 'Ховд',
  'Asia/Dili': 'Дили',
  'Asia/Samarkand': 'Самарканд',
  'Asia/Atyrau': 'Атырау',
  'Asia/Aqtau': 'Актау',
  'Asia/Oral': 'Уральск',
  'Asia/Qyzylorda': 'Кызылорда',
  'Asia/Qostanay': 'Костанай',
  'Indian/Maldives': 'Мальдивы',
  'Indian/Mauritius': 'Маврикий',
  'Indian/Mahe': 'Сейшелы',
  'Indian/Reunion': 'Реюньон',
  'Africa/Cairo': 'Каир',
  'Africa/Casablanca': 'Касабланка',
  'Africa/Algiers': 'Алжир',
  'Africa/Tunis': 'Тунис',
  'Africa/Tripoli': 'Триполи',
  'Africa/Lagos': 'Лагос',
  'Africa/Accra': 'Аккра',
  'Africa/Abidjan': 'Абиджан',
  'Africa/Dakar': 'Дакар',
  'Africa/Nairobi': 'Найроби',
  'Africa/Addis_Ababa': 'Аддис-Абеба',
  'Africa/Johannesburg': 'Йоханнесбург',
  'Africa/Khartoum': 'Хартум',
  'Africa/Kampala': 'Кампала',
  'Africa/Luanda': 'Луанда',
  'Africa/Harare': 'Хараре',
  'Africa/Dar_es_Salaam': 'Дар-эс-Салам',
  'America/New_York': 'Нью-Йорк',
  'America/Detroit': 'Детройт',
  'America/Chicago': 'Чикаго',
  'America/Denver': 'Денвер',
  'America/Phoenix': 'Финикс',
  'America/Los_Angeles': 'Лос-Анджелес',
  'America/Anchorage': 'Анкоридж',
  'America/Toronto': 'Торонто',
  'America/Vancouver': 'Ванкувер',
  'America/Edmonton': 'Эдмонтон',
  'America/Winnipeg': 'Виннипег',
  'America/Halifax': 'Галифакс',
  'America/St_Johns': 'Сент-Джонс',
  'America/Regina': 'Реджайна',
  'America/Mexico_City': 'Мехико',
  'America/Cancun': 'Канкун',
  'America/Tijuana': 'Тихуана',
  'America/Monterrey': 'Монтеррей',
  'America/Havana': 'Гавана',
  'America/Jamaica': 'Ямайка',
  'America/Santo_Domingo': 'Санто-Доминго',
  'America/Puerto_Rico': 'Пуэрто-Рико',
  'America/Panama': 'Панама',
  'America/Costa_Rica': 'Коста-Рика',
  'America/Guatemala': 'Гватемала',
  'America/Bogota': 'Богота',
  'America/Lima': 'Лима',
  'America/Caracas': 'Каракас',
  'America/La_Paz': 'Ла-Пас',
  'America/Guayaquil': 'Гуаякиль',
  'America/Santiago': 'Сантьяго',
  'America/Asuncion': 'Асунсьон',
  'America/Montevideo': 'Монтевидео',
  'America/Buenos_Aires': 'Буэнос-Айрес',
  'America/Argentina/Buenos_Aires': 'Буэнос-Айрес',
  'America/Sao_Paulo': 'Сан-Паулу',
  'America/Manaus': 'Манаус',
  'America/Fortaleza': 'Форталеза',
  'America/Bahia': 'Баия',
  'America/Nuuk': 'Нуук',
  'America/Godthab': 'Нуук',
  'Australia/Sydney': 'Сидней',
  'Australia/Melbourne': 'Мельбурн',
  'Australia/Brisbane': 'Брисбен',
  'Australia/Perth': 'Перт',
  'Australia/Adelaide': 'Аделаида',
  'Australia/Darwin': 'Дарвин',
  'Australia/Hobart': 'Хобарт',
  'Pacific/Auckland': 'Окленд',
  'Pacific/Fiji': 'Фиджи',
  'Pacific/Honolulu': 'Гонолулу',
  'Pacific/Guam': 'Гуам',
  'Pacific/Tahiti': 'Таити',
  'Pacific/Port_Moresby': 'Порт-Морсби',
  'Pacific/Niue': 'Ниуэ',
  'Pacific/Midway': 'Мидуэй',
  'Pacific/Pago_Pago': 'Паго-Паго',
  'America/Adak': 'Адак',
  'Pacific/Rarotonga': 'Раротонга',
  'Pacific/Marquesas': 'Маркизские острова',
  'America/Juneau': 'Джуно',
  'America/Metlakatla': 'Метлакатла',
  'America/Nome': 'Ном',
  'America/Sitka': 'Ситка',
  'America/Yakutat': 'Якутат',
  'Pacific/Gambier': 'Гамбье',
  'Pacific/Pitcairn': 'Питкэрн',
  'America/Boise': 'Бойсе',
  'America/Cambridge_Bay': 'Кеймбридж-Бей',
  'America/Ciudad_Juarez': 'Сьюдад-Хуарес',
  'America/Inuvik': 'Инувик',
  'America/Creston': 'Крестон',
  'America/Dawson_Creek': 'Досон-Крик',
  'America/Fort_Nelson': 'Форт-Нельсон',
  'America/Hermosillo': 'Эрмосильо',
  'America/Mazatlan': 'Масатлан',
  'America/Dawson': 'Доусон',
  'America/Whitehorse': 'Уайтхорс',
  'Pacific/Galapagos': 'Галапагосы',
  'America/Indiana/Knox': 'Нокс',
  'America/Indiana/Tell_City': 'Телл-Сити',
  'America/Matamoros': 'Матаморос',
  'America/Menominee': 'Меномини',
  'America/North_Dakota/Beulah': 'Бойла, Северная Дакота',
  'America/North_Dakota/Center': 'Сентер, Северная Дакота',
  'America/North_Dakota/New_Salem': 'Нью-Сейлем, Северная Дакота',
  'America/Ojinaga': 'Охинага',
  'America/Rankin_Inlet': 'Ранкин-Инлет',
  'America/Resolute': 'Резольют',
  'America/Bahia_Banderas': 'Баия-де-Бандерас',
  'America/Belize': 'Белиз',
  'America/Chihuahua': 'Чиуауа',
  'America/El_Salvador': 'Сальвадор',
  'America/Managua': 'Манагуа',
  'America/Merida': 'Мерида',
  'America/Swift_Current': 'Свифт-Каррент',
  'America/Tegucigalpa': 'Тегусигальпа',
  'America/Eirunepe': 'Эйрунепе',
  'America/Rio_Branco': 'Риу-Бранку',
  'America/Grand_Turk': 'Гранд-Терк',
  'America/Indiana/Marengo': 'Маренго',
  'America/Indiana/Petersburg': 'Питерсберг',
  'America/Indiana/Vevay': 'Вивей',
  'America/Indiana/Vincennes': 'Винсенс',
  'America/Indiana/Winamac': 'Уинамак',
  'America/Indianapolis': 'Индианаполис',
  'America/Indiana/Indianapolis': 'Индианаполис',
  'America/Iqaluit': 'Икалуит',
  'America/Kentucky/Monticello': 'Монтиселло',
  'America/Louisville': 'Луисвилл',
  'America/Kentucky/Louisville': 'Луисвилл',
  'America/Nassau': 'Нассау',
  'America/Port-au-Prince': 'Порт-о-Пренс',
  'America/Cayman': 'Каймановы острова',
  'America/Coral_Harbour': 'Корал-Харбор',
  'America/Atikokan': 'Атикокан',
  'Pacific/Easter': 'Остров Пасхи',
  'America/Boa_Vista': 'Боа-Виста',
  'America/Campo_Grande': 'Кампу-Гранди',
  'America/Cuiaba': 'Куяба',
  'America/Porto_Velho': 'Порту-Велью',
  'America/Glace_Bay': 'Глейс-Бей',
  'America/Goose_Bay': 'Гус-Бей',
  'America/Moncton': 'Монктон',
  'America/Thule': 'Туле',
  'America/Anguilla': 'Ангилья',
  'America/Antigua': 'Антигуа',
  'America/Aruba': 'Аруба',
  'America/Barbados': 'Барбадос',
  'America/Blanc-Sablon': 'Блан-Саблон',
  'America/Curacao': 'Кюрасао',
  'America/Dominica': 'Доминика',
  'America/Grenada': 'Гренада',
  'America/Guadeloupe': 'Гваделупа',
  'America/Kralendijk': 'Кралендейк',
  'America/Lower_Princes': 'Лоуэр-Принсес',
  'America/Marigot': 'Мариго',
  'America/Martinique': 'Мартиника',
  'America/Montserrat': 'Монтсеррат',
  'America/Port_of_Spain': 'Порт-оф-Спейн',
  'America/St_Barthelemy': 'Сен-Бартелеми',
  'America/St_Kitts': 'Сент-Китс',
  'America/St_Lucia': 'Сент-Люсия',
  'America/St_Thomas': 'Сент-Томас',
  'America/St_Vincent': 'Сент-Винсент',
  'America/Tortola': 'Тортола',
  'America/Guyana': 'Гайана',
  'America/Argentina/La_Rioja': 'Ла-Риоха',
  'America/Argentina/Rio_Gallegos': 'Рио-Гальегос',
  'America/Argentina/Salta': 'Сальта',
  'America/Argentina/San_Juan': 'Сан-Хуан, Аргентина',
  'America/Argentina/San_Luis': 'Сан-Луис',
  'America/Argentina/Tucuman': 'Тукуман',
  'America/Argentina/Ushuaia': 'Ушуайя',
  'America/Catamarca': 'Катамарка',
  'America/Argentina/Catamarca': 'Катамарка',
  'America/Cordoba': 'Кордова',
  'America/Argentina/Cordoba': 'Кордова',
  'America/Jujuy': 'Жужуй',
  'America/Argentina/Jujuy': 'Жужуй',
  'America/Mendoza': 'Мендоса',
  'America/Argentina/Mendoza': 'Мендоса',
  'America/Araguaina': 'Арагуаина',
  'America/Belem': 'Белен',
  'America/Maceio': 'Масейо',
  'America/Recife': 'Ресифи',
  'America/Santarem': 'Сантарен',
  'America/Coyhaique': 'Койайке',
  'Antarctica/Palmer': 'Станция Палмер',
  'America/Punta_Arenas': 'Пунта-Аренас',
  'Antarctica/Rothera': 'Станция Ротера',
  'America/Miquelon': 'Микелон',
  'America/Paramaribo': 'Парамарибо',
  'Atlantic/Stanley': 'Стэнли',
  'America/Cayenne': 'Кайенна',
  'America/Scoresbysund': 'Скорсбисунн',
  'America/Noronha': 'Фернанду-ди-Норонья',
  'Atlantic/South_Georgia': 'Южная Георгия',
  'Atlantic/Faeroe': 'Фарерские острова',
  'Atlantic/Faroe': 'Фарерские острова',
  'Africa/Bamako': 'Бамако',
  'Africa/Banjul': 'Банжул',
  'Africa/Bissau': 'Бисау',
  'Africa/Conakry': 'Конакри',
  'America/Danmarkshavn': 'Данмарксхавн',
  'Africa/Freetown': 'Фритаун',
  'Africa/Lome': 'Ломе',
  'Africa/Monrovia': 'Монровия',
  'Africa/Nouakchott': 'Нуакшот',
  'Africa/Ouagadougou': 'Уагадугу',
  'Africa/Sao_Tome': 'Сан-Томе',
  'Atlantic/St_Helena': 'Остров Святой Елены',
  'Antarctica/Troll': 'Станция Тролль',
  'Africa/Bangui': 'Банги',
  'Africa/Brazzaville': 'Браззавиль',
  'Africa/Douala': 'Дуала',
  'Africa/Kinshasa': 'Киншаса',
  'Africa/Libreville': 'Либревиль',
  'Africa/Malabo': 'Малабо',
  'Africa/Ndjamena': 'Нджамена',
  'Africa/Niamey': 'Ниамей',
  'Africa/Porto-Novo': 'Порто-Ново',
  'Africa/El_Aaiun': 'Эль-Аюн',
  'Africa/Ceuta': 'Сеута',
  'Africa/Blantyre': 'Блантайр',
  'Africa/Bujumbura': 'Бужумбура',
  'Africa/Gaborone': 'Габороне',
  'Africa/Juba': 'Джуба',
  'Africa/Kigali': 'Кигали',
  'Africa/Lubumbashi': 'Лубумбаши',
  'Africa/Lusaka': 'Лусака',
  'Africa/Maputo': 'Мапуту',
  'Africa/Windhoek': 'Виндхук',
  'Africa/Maseru': 'Масеру',
  'Africa/Mbabane': 'Мбабане',
  'Indian/Antananarivo': 'Антананариву',
  'Africa/Asmera': 'Асмэра',
  'Africa/Asmara': 'Асмэра',
  'Indian/Comoro': 'Коморы',
  'Africa/Djibouti': 'Джибути',
  'Indian/Mayotte': 'Майотта',
  'Africa/Mogadishu': 'Могадишо',
  'Antarctica/Syowa': 'Станция Сёва',
  'Antarctica/Vostok': 'Станция Восток',
  'Antarctica/Mawson': 'Станция Моусон',
  'Indian/Kerguelen': 'Кергелен',
  'Indian/Chagos': 'Чагос',
  'Indian/Cocos': 'Кокосовые острова',
  'Antarctica/Davis': 'Станция Дейвис',
  'Indian/Christmas': 'Остров Рождества',
  'Antarctica/Casey': 'Станция Кейси',
  'Australia/Eucla': 'Юкла',
  'Pacific/Palau': 'Палау',
  'Australia/Lindeman': 'Линдеман',
  'Antarctica/DumontDUrville': 'Станция Дюмон-д’Юрвиль',
  'Pacific/Truk': 'Чуук',
  'Pacific/Chuuk': 'Чуук',
  'Pacific/Saipan': 'Сайпан',
  'Australia/Broken_Hill': 'Брокен-Хилл',
  'Pacific/Bougainville': 'Бугенвиль',
  'Pacific/Efate': 'Эфате',
  'Antarctica/Macquarie': 'Маккуори',
  'Pacific/Kosrae': 'Косраэ',
  'Australia/Lord_Howe': 'Лорд-Хау',
  'Pacific/Noumea': 'Нумеа',
  'Pacific/Ponape': 'Понпеи',
  'Pacific/Pohnpei': 'Понпеи',
  'Pacific/Guadalcanal': 'Гуадалканал',
  'Pacific/Kwajalein': 'Кваджалейн',
  'Pacific/Majuro': 'Маджуро',
  'Pacific/Nauru': 'Науру',
  'Pacific/Norfolk': 'Норфолк',
  'Pacific/Tarawa': 'Тарава',
  'Pacific/Funafuti': 'Фунафути',
  'Pacific/Wallis': 'Уоллис',
  'Pacific/Wake': 'Уэйк',
  'Pacific/Apia': 'Апиа',
  'Antarctica/McMurdo': 'Станция Мак-Мердо',
  'Pacific/Enderbury': 'Эндербери',
  'Pacific/Kanton': 'Кантон, Кирибати',
  'Pacific/Fakaofo': 'Факаофо',
  'Pacific/Tongatapu': 'Тонгатапу',
  'Pacific/Chatham': 'Чатем',
  'Pacific/Kiritimati': 'Киритимати',
};

/** Запасной список, если браузер не умеет перечислять пояса (старые Safari и Edge). */
const FALLBACK = [
  'Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk',
  'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok', 'Asia/Magadan',
  'Asia/Kamchatka', 'Europe/Minsk', 'Europe/Kyiv', 'Asia/Almaty', 'Asia/Tbilisi', 'Asia/Yerevan',
  'Asia/Baku', 'Asia/Tashkent', 'Europe/Berlin', 'Europe/London', 'Europe/Lisbon', 'Asia/Dubai',
  'Asia/Bangkok', 'America/New_York', 'America/Los_Angeles', 'UTC',
];

/**
 * Смещение пояса от UTC в минутах на заданный момент.
 * Считаем через форматирование той же даты в нужном поясе — это единственный способ,
 * который учитывает и переход на летнее время, и исторические правки правил.
 */
export function offsetMinutes(timeZone: string, at: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at);
    const v: Record<string, number> = {};
    for (const p of parts) if (p.type !== 'literal') v[p.type] = Number(p.value);
    // час 24 вместо 0 встречается в некоторых движках — приводим к обычному виду
    const hour = v.hour === 24 ? 0 : v.hour;
    const asIfUtc = Date.UTC(v.year, v.month - 1, v.day, hour, v.minute, v.second);
    return Math.round((asIfUtc - at.getTime()) / 60_000);
  } catch {
    return 0; // неизвестный пояс не должен ронять экран настроек
  }
}

/** «+03:00», «−05:30», «+00:00» — как в системных настройках. */
export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '−' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export type TimezoneOption = { id: string; label: string; offset: number };

/**
 * Все пояса, отсортированные по смещению — привычный порядок для такого списка.
 * При равном смещении сортируем по названию, чтобы порядок не прыгал между заходами.
 */
const FOREIGN = typeof document !== 'undefined' && !isRuBuild();
const POPULAR = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'UTC'];
const popularRank = (id: string) => { const i = POPULAR.indexOf(id); return i < 0 ? POPULAR.length : i; };
/** #5431 п. 2: популярные пояса России и СНГ — сверху списка в RU. */
export const RU_POPULAR = ['Europe/Moscow', 'Europe/Kaliningrad', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk',
  'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Vladivostok', 'Europe/Minsk', 'Europe/Kyiv', 'Asia/Almaty', 'Asia/Tashkent', 'Asia/Bishkek'];
/** Русское имя пояса от браузера: «Центральная Европа (Paris)»; не знает — город как есть. */
function ruZoneName(id: string, city: string): string {
  try {
    const n = new Intl.DateTimeFormat('ru-RU', { timeZone: id, timeZoneName: 'longGeneric' }).formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value;
    return n && !/^GMT|^UTC/.test(n) ? `${n} (${city})` : city;
  } catch { return city; }
}

export function listTimezones(at: Date = new Date()): TimezoneOption[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  let ids: string[];
  try {
    ids = supported ? supported('timeZone') : FALLBACK;
  } catch {
    ids = FALLBACK;
  }
  if (!ids.includes('UTC')) ids = [...ids, 'UTC'];

  return ids
    .map((id) => {
      const offset = offsetMinutes(id, at);
      // «Europe/Moscow» → «Москва…», «America/New_York» → «New York», «UTC» → «UTC»
      const city = id.split('/').slice(1).join(' / ').replace(/_/g, ' ') || id;
      // #5431 п. 2: в RU всё по-русски — свои названия городов, остальным — русское имя пояса от браузера
      const name = FOREIGN ? city : RU_NAMES[id] ?? ruZoneName(id, city);
      // #5494 п. 3: одна запись пояса везде — «Бишкек (UTC+6)», как в tzHuman
      return { id, offset, label: `${name} (${utcShort(offset)})` };
    })
    .sort((a, b) => a.offset - b.offset || a.label.localeCompare(b.label, 'ru'))
    // #5275 п. 14: за рубежом сверху популярные пояса США и Европы (в RU популярные поднимает TimezonePicker)
    .sort((a, b) => (FOREIGN ? popularRank(a.id) - popularRank(b.id) : 0));
}

/** Пояс из настроек компьютера — им заполняем поле по кнопке. */
export function browserTimezone(): string {
  // #5419: настоящий пояс устройства — Intl.DateTimeFormat() после входа отдаёт пояс профиля
  return deviceTimeZone();
}

/** «UTC+6», «UTC−3:30» — коротко, как в подписях. */
function utcShort(off: number): string {
  const h = Math.trunc(Math.abs(off) / 60); const m = Math.abs(off) % 60;
  return `UTC${off < 0 ? '−' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** #5431 пп. 5, 11, 18: пояс одной строкой — «Москва (UTC+3)», «Нью-Йорк — восточное время (UTC−5)». */
export function tzHuman(id: string | null | undefined, at: Date = new Date()): string {
  if (!id) return '';
  const off = offsetMinutes(id, at);
  const utc = utcShort(off);
  const city = id.split('/').slice(1).join(' / ').replace(/_/g, ' ') || id;
  const name = FOREIGN ? city : (RU_NAMES[id] ?? ruZoneName(id, city)).split(',')[0];
  return `${name} (${utc})`;
}
