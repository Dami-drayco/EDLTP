// Nigeria administrative coverage: all 36 states + FCT Abuja (37) and all
// 774 Local Government Areas / Area Councils. State coordinates are the
// state centroid used to centre the map and seed demo coverage; LGA-level
// coordinates are not included yet.
export interface NigeriaState {
  id: string;
  name: string;
  capital: string;
  region:
    | "South West"
    | "South South"
    | "South East"
    | "North Central"
    | "North West"
    | "North East";
  lat: number;
  lng: number;
  lgas: readonly string[];
}

export const NIGERIA_STATES: readonly NigeriaState[] = [
  {
    id: "abia",
    name: "Abia",
    capital: "Umuahia",
    region: "South East",
    lat: 5.4527,
    lng: 7.5248,
    lgas: ["Aba North","Aba South","Arochukwu","Bende","Ikwuano","Isiala Ngwa North","Isiala Ngwa South","Isuikwuato","Obi Ngwa","Ohafia","Osisioma","Ugwunagbo","Ukwa East","Ukwa West","Umuahia North","Umuahia South","Umu Nneochi"],
  },
  {
    id: "adamawa",
    name: "Adamawa",
    capital: "Yola",
    region: "North East",
    lat: 9.3265,
    lng: 12.3984,
    lgas: ["Demsa","Fufure","Ganye","Gayuk","Gombi","Grie","Hong","Jada","Lamurde","Madagali","Maiha","Mayo Belwa","Michika","Mubi North","Mubi South","Numan","Shelleng","Song","Toungo","Yola North","Yola South"],
  },
  {
    id: "akwa-ibom",
    name: "Akwa Ibom",
    capital: "Uyo",
    region: "South South",
    lat: 4.9057,
    lng: 7.8537,
    lgas: ["Abak","Eastern Obolo","Eket","Esit Eket","Essien Udim","Etim Ekpo","Etinan","Ibeno","Ibesikpo Asutan","Ibiono-Ibom","Ika","Ikono","Ikot Abasi","Ikot Ekpene","Ini","Itu","Mbo","Mkpat-Enin","Nsit-Atai","Nsit-Ibom","Nsit-Ubium","Obot Akara","Okobo","Onna","Oron","Oruk Anam","Udung-Uko","Ukanafun","Uruan","Urue-Offong/Oruko","Uyo"],
  },
  {
    id: "anambra",
    name: "Anambra",
    capital: "Awka",
    region: "South East",
    lat: 6.2209,
    lng: 6.937,
    lgas: ["Aguata","Anambra East","Anambra West","Anaocha","Awka North","Awka South","Ayamelum","Dunukofia","Ekwusigo","Idemili North","Idemili South","Ihiala","Njikoka","Nnewi North","Nnewi South","Ogbaru","Onitsha North","Onitsha South","Orumba North","Orumba South","Oyi"],
  },
  {
    id: "bauchi",
    name: "Bauchi",
    capital: "Bauchi",
    region: "North East",
    lat: 10.7761,
    lng: 9.9992,
    lgas: ["Alkaleri","Bauchi","Bogoro","Damban","Darazo","Dass","Gamawa","Ganjuwa","Giade","Itas/Gadau","Jama'are","Katagum","Kirfi","Misau","Ningi","Shira","Tafawa Balewa","Toro","Warji","Zaki"],
  },
  {
    id: "bayelsa",
    name: "Bayelsa",
    capital: "Yenagoa",
    region: "South South",
    lat: 4.7719,
    lng: 6.0699,
    lgas: ["Brass","Ekeremor","Kolokuma/Opokuma","Nembe","Ogbia","Sagbama","Southern Ijaw","Yenagoa"],
  },
  {
    id: "benue",
    name: "Benue",
    capital: "Makurdi",
    region: "North Central",
    lat: 7.3369,
    lng: 8.7404,
    lgas: ["Ado","Agatu","Apa","Buruku","Gboko","Guma","Gwer East","Gwer West","Katsina-Ala","Konshisha","Kwande","Logo","Makurdi","Obi","Ogbadibo","Ohimini","Oju","Okpokwu","Otukpo","Tarka","Ukum","Ushongo","Vandeikya"],
  },
  {
    id: "borno",
    name: "Borno",
    capital: "Maiduguri",
    region: "North East",
    lat: 11.8846,
    lng: 13.152,
    lgas: ["Abadam","Askira/Uba","Bama","Bayo","Biu","Chibok","Damboa","Dikwa","Gubio","Guzamala","Gwoza","Hawul","Jere","Kaga","Kala/Balge","Konduga","Kukawa","Kwaya Kusar","Mafa","Magumeri","Maiduguri","Marte","Mobbar","Monguno","Ngala","Nganzai","Shani"],
  },
  {
    id: "cross-river",
    name: "Cross River",
    capital: "Calabar",
    region: "South South",
    lat: 5.8702,
    lng: 8.5988,
    lgas: ["Abi","Akamkpa","Akpabuyo","Bakassi","Bekwarra","Biase","Boki","Calabar Municipal","Calabar South","Etung","Ikom","Obanliku","Obubra","Obudu","Odukpani","Ogoja","Yakuur","Yala"],
  },
  {
    id: "delta",
    name: "Delta",
    capital: "Asaba",
    region: "South South",
    lat: 5.704,
    lng: 5.9339,
    lgas: ["Aniocha North","Aniocha South","Bomadi","Burutu","Ethiope East","Ethiope West","Ika North East","Ika South","Isoko North","Isoko South","Ndokwa East","Ndokwa West","Okpe","Oshimili North","Oshimili South","Patani","Sapele","Udu","Ughelli North","Ughelli South","Ukwuani","Uvwie","Warri North","Warri South","Warri South West"],
  },
  {
    id: "ebonyi",
    name: "Ebonyi",
    capital: "Abakaliki",
    region: "South East",
    lat: 6.2649,
    lng: 8.0137,
    lgas: ["Abakaliki","Afikpo North","Afikpo South","Ebonyi","Ezza North","Ezza South","Ikwo","Ishielu","Ivo","Izzi","Ohaozara","Ohaukwu","Onicha"],
  },
  {
    id: "edo",
    name: "Edo",
    capital: "Benin City",
    region: "South South",
    lat: 6.6342,
    lng: 5.9304,
    lgas: ["Akoko-Edo","Egor","Esan Central","Esan North-East","Esan South-East","Esan West","Etsako Central","Etsako East","Etsako West","Igueben","Ikpoba Okha","Orhionmwon","Oredo","Ovia North-East","Ovia South-West","Owan East","Owan West","Uhunmwonde"],
  },
  {
    id: "ekiti",
    name: "Ekiti",
    capital: "Ado Ekiti",
    region: "South West",
    lat: 7.719,
    lng: 5.311,
    lgas: ["Ado Ekiti","Efon","Ekiti East","Ekiti South-West","Ekiti West","Emure","Gbonyin","Ido Osi","Ijero","Ikere","Ikole","Ilejemeje","Irepodun/Ifelodun","Ise/Orun","Moba","Oye"],
  },
  {
    id: "enugu",
    name: "Enugu",
    capital: "Enugu",
    region: "South East",
    lat: 6.5364,
    lng: 7.4356,
    lgas: ["Aninri","Awgu","Enugu East","Enugu North","Enugu South","Ezeagu","Igbo Etiti","Igbo Eze North","Igbo Eze South","Isi Uzo","Nkanu East","Nkanu West","Nsukka","Oji River","Udenu","Udi","Uzo Uwani"],
  },
  {
    id: "fct-abuja",
    name: "FCT Abuja",
    capital: "Abuja",
    region: "North Central",
    lat: 9.0765,
    lng: 7.3986,
    lgas: ["Abaji","Bwari","Gwagwalada","Kuje","Kwali","Municipal Area Council"],
  },
  {
    id: "gombe",
    name: "Gombe",
    capital: "Gombe",
    region: "North East",
    lat: 10.3638,
    lng: 11.1928,
    lgas: ["Akko","Balanga","Billiri","Dukku","Funakaye","Gombe","Kaltungo","Kwami","Nafada","Shongom","Yamaltu/Deba"],
  },
  {
    id: "imo",
    name: "Imo",
    capital: "Owerri",
    region: "South East",
    lat: 5.572,
    lng: 7.0588,
    lgas: ["Aboh Mbaise","Ahiazu Mbaise","Ehime Mbano","Ezinihitte","Ideato North","Ideato South","Ihitte/Uboma","Ikeduru","Isiala Mbano","Isu","Mbaitoli","Ngor Okpala","Njaba","Nkwerre","Nwangele","Obowo","Oguta","Ohaji/Egbema","Okigwe","Orlu","Orsu","Oru East","Oru West","Owerri Municipal","Owerri North","Owerri West","Unuimo"],
  },
  {
    id: "jigawa",
    name: "Jigawa",
    capital: "Dutse",
    region: "North West",
    lat: 12.228,
    lng: 9.5616,
    lgas: ["Auyo","Babura","Biriniwa","Birnin Kudu","Buji","Dutse","Gagarawa","Garki","Gumel","Guri","Gwaram","Gwiwa","Hadejia","Jahun","Kafin Hausa","Kaugama","Kazaure","Kiri Kasama","Kiyawa","Maigatari","Malam Madori","Miga","Ringim","Roni","Sule Tankarkar","Taura","Yankwashi"],
  },
  {
    id: "kaduna",
    name: "Kaduna",
    capital: "Kaduna",
    region: "North West",
    lat: 10.3764,
    lng: 7.7095,
    lgas: ["Birnin Gwari","Chikun","Giwa","Igabi","Ikara","Jaba","Jema'a","Kachia","Kaduna North","Kaduna South","Kagarko","Kajuru","Kaura","Kauru","Kubau","Kudan","Lere","Makarfi","Sabon Gari","Sanga","Soba","Zangon Kataf","Zaria"],
  },
  {
    id: "kano",
    name: "Kano",
    capital: "Kano",
    region: "North West",
    lat: 11.7471,
    lng: 8.5247,
    lgas: ["Ajingi","Albasu","Bagwai","Bebeji","Bichi","Bunkure","Dala","Dambatta","Dawakin Kudu","Dawakin Tofa","Doguwa","Fagge","Gabasawa","Garko","Garun Mallam","Gaya","Gezawa","Gwale","Gwarzo","Kabo","Kano Municipal","Karaye","Kibiya","Kiru","Kumbotso","Kunchi","Kura","Madobi","Makoda","Minjibir","Nasarawa","Rano","Rimin Gado","Rogo","Shanono","Sumaila","Takai","Tarauni","Tofa","Tsanyawa","Tudun Wada","Ungogo","Warawa","Wudil"],
  },
  {
    id: "katsina",
    name: "Katsina",
    capital: "Katsina",
    region: "North West",
    lat: 12.3797,
    lng: 7.6306,
    lgas: ["Bakori","Batagarawa","Batsari","Baure","Bindawa","Charanchi","Dandume","Danja","Dan Musa","Daura","Dutsi","Dutsin Ma","Faskari","Funtua","Ingawa","Jibia","Kafur","Kaita","Kankara","Kankia","Katsina","Kurfi","Kusada","Mai'Adua","Malumfashi","Mani","Mashi","Matazu","Musawa","Rimi","Sabuwa","Safana","Sandamu","Zango"],
  },
  {
    id: "kebbi",
    name: "Kebbi",
    capital: "Birnin Kebbi",
    region: "North West",
    lat: 11.4942,
    lng: 4.2333,
    lgas: ["Aleiro","Arewa Dandi","Argungu","Augie","Bagudo","Birnin Kebbi","Bunza","Dandi","Fakai","Gwandu","Jega","Kalgo","Koko/Besse","Maiyama","Ngaski","Sakaba","Shanga","Suru","Wasagu/Danko","Yauri","Zuru"],
  },
  {
    id: "kogi",
    name: "Kogi",
    capital: "Lokoja",
    region: "North Central",
    lat: 7.7337,
    lng: 6.6906,
    lgas: ["Adavi","Ajaokuta","Ankpa","Bassa","Dekina","Ibaji","Idah","Igalamela Odolu","Ijumu","Kabba/Bunu","Kogi","Lokoja","Mopa Muro","Ofu","Ogori/Magongo","Okehi","Okene","Olamaboro","Omala","Yagba East","Yagba West"],
  },
  {
    id: "kwara",
    name: "Kwara",
    capital: "Ilorin",
    region: "North Central",
    lat: 8.9669,
    lng: 4.3874,
    lgas: ["Asa","Baruten","Edu","Ekiti","Ifelodun","Ilorin East","Ilorin South","Ilorin West","Irepodun","Isin","Kaiama","Moro","Offa","Oke Ero","Oyun","Pategi"],
  },
  {
    id: "lagos",
    name: "Lagos",
    capital: "Ikeja",
    region: "South West",
    lat: 6.5244,
    lng: 3.3792,
    lgas: ["Agege","Ajeromi-Ifelodun","Alimosho","Amuwo-Odofin","Apapa","Badagry","Epe","Eti-Osa","Ibeju-Lekki","Ifako-Ijaiye","Ikeja","Ikorodu","Kosofe","Lagos Island","Lagos Mainland","Mushin","Ojo","Oshodi-Isolo","Shomolu","Surulere"],
  },
  {
    id: "nasarawa",
    name: "Nasarawa",
    capital: "Lafia",
    region: "North Central",
    lat: 8.4998,
    lng: 8.1997,
    lgas: ["Akwanga","Awe","Doma","Karu","Keana","Keffi","Kokona","Lafia","Nasarawa","Nasarawa Egon","Obi","Toto","Wamba"],
  },
  {
    id: "niger",
    name: "Niger",
    capital: "Minna",
    region: "North Central",
    lat: 9.9309,
    lng: 5.5983,
    lgas: ["Agaie","Agwara","Bida","Borgu","Bosso","Chanchaga","Edati","Gbako","Gurara","Katcha","Kontagora","Lapai","Lavun","Magama","Mariga","Mashegu","Mokwa","Moya","Paikoro","Rafi","Rijau","Shiroro","Suleja","Tafa","Wushishi"],
  },
  {
    id: "ogun",
    name: "Ogun",
    capital: "Abeokuta",
    region: "South West",
    lat: 6.998,
    lng: 3.4737,
    lgas: ["Abeokuta North","Abeokuta South","Ado-Odo/Ota","Egbado North","Egbado South","Ewekoro","Ifo","Ijebu East","Ijebu North","Ijebu North East","Ijebu Ode","Ikenne","Imeko Afon","Ipokia","Obafemi Owode","Odeda","Odogbolu","Ogun Waterside","Remo North","Shagamu"],
  },
  {
    id: "ondo",
    name: "Ondo",
    capital: "Akure",
    region: "South West",
    lat: 7.1,
    lng: 4.8417,
    lgas: ["Akoko North-East","Akoko North-West","Akoko South-East","Akoko South-West","Akure North","Akure South","Ese Odo","Idanre","Ifedore","Ilaje","Ile Oluji/Okeigbo","Irele","Odigbo","Okitipupa","Ondo East","Ondo West","Ose","Owo"],
  },
  {
    id: "osun",
    name: "Osun",
    capital: "Osogbo",
    region: "South West",
    lat: 7.5629,
    lng: 4.52,
    lgas: ["Aiyedaade","Aiyedire","Atakunmosa East","Atakunmosa West","Boluwaduro","Boripe","Ede North","Ede South","Egbedore","Ejigbo","Ife Central","Ife East","Ife North","Ife South","Ifedayo","Ifelodun","Ila","Ilesa East","Ilesa West","Irepodun","Irewole","Isokan","Iwo","Obokun","Odo Otin","Ola Oluwa","Olorunda","Oriade","Orolu","Osogbo"],
  },
  {
    id: "oyo",
    name: "Oyo",
    capital: "Ibadan",
    region: "South West",
    lat: 8.1574,
    lng: 3.6147,
    lgas: ["Afijio","Akinyele","Atiba","Atisbo","Egbeda","Ibadan North","Ibadan North-East","Ibadan North-West","Ibadan South-East","Ibadan South-West","Ibarapa Central","Ibarapa East","Ibarapa North","Ido","Irepo","Iseyin","Itesiwaju","Iwajowa","Kajola","Lagelu","Ogbomosho North","Ogbomosho South","Ogo Oluwa","Olorunsogo","Oluyole","Ona Ara","Orelope","Ori Ire","Oyo East","Oyo West","Saki East","Saki West","Surulere"],
  },
  {
    id: "plateau",
    name: "Plateau",
    capital: "Jos",
    region: "North Central",
    lat: 9.2182,
    lng: 9.5179,
    lgas: ["Barkin Ladi","Bassa","Bokkos","Jos East","Jos North","Jos South","Kanam","Kanke","Langtang North","Langtang South","Mangu","Mikang","Pankshin","Qua'an Pan","Riyom","Shendam","Wase"],
  },
  {
    id: "rivers",
    name: "Rivers",
    capital: "Port Harcourt",
    region: "South South",
    lat: 4.8396,
    lng: 6.9112,
    lgas: ["Abua/Odual","Ahoada East","Ahoada West","Akuku-Toru","Andoni","Asari-Toru","Bonny","Degema","Eleme","Emohua","Etche","Gokana","Ikwerre","Khana","Obio/Akpor","Ogba/Egbema/Ndoni","Ogu/Bolo","Okrika","Omuma","Opobo/Nkoro","Oyigbo","Port Harcourt","Tai"],
  },
  {
    id: "sokoto",
    name: "Sokoto",
    capital: "Sokoto",
    region: "North West",
    lat: 13.0533,
    lng: 5.3223,
    lgas: ["Binji","Bodinga","Dange Shuni","Gada","Goronyo","Gudu","Gwadabawa","Illela","Isa","Kebbe","Kware","Rabah","Sabon Birni","Shagari","Silame","Sokoto North","Sokoto South","Tambuwal","Tangaza","Tureta","Wamako","Wurno","Yabo"],
  },
  {
    id: "taraba",
    name: "Taraba",
    capital: "Jalingo",
    region: "North East",
    lat: 7.9994,
    lng: 10.774,
    lgas: ["Ardo Kola","Bali","Donga","Gashaka","Gassol","Ibi","Jalingo","Karim Lamido","Kumi","Lau","Sardauna","Takum","Ussa","Wukari","Yorro","Zing"],
  },
  {
    id: "yobe",
    name: "Yobe",
    capital: "Damaturu",
    region: "North East",
    lat: 12.2939,
    lng: 11.439,
    lgas: ["Bade","Bursari","Damaturu","Fika","Fune","Geidam","Gujba","Gulani","Jakusko","Karasuwa","Machina","Nangere","Nguru","Potiskum","Tarmuwa","Yunusari","Yusufari"],
  },
  {
    id: "zamfara",
    name: "Zamfara",
    capital: "Gusau",
    region: "North West",
    lat: 12.1222,
    lng: 6.2236,
    lgas: ["Anka","Bakura","Birnin Magaji/Kiyaw","Bukkuyum","Bungudu","Chafe","Gummi","Gusau","Kaura Namoda","Maradun","Maru","Shinkafi","Talata Mafara","Zurmi"],
  },
];

export const NIGERIA_STATE_COUNT = NIGERIA_STATES.length;
export const NIGERIA_LGA_COUNT = NIGERIA_STATES.reduce(
  (sum, state) => sum + state.lgas.length,
  0,
);

export const stateById = (id: string | null | undefined) =>
  NIGERIA_STATES.find((state) => state.id === id);

export const isValidArea = (
  stateId: string | null | undefined,
  lga: string | null | undefined,
) => {
  const state = stateById(stateId);
  return Boolean(state && lga && state.lgas.includes(lga));
};

export const areaLabel = (
  stateId: string | null | undefined,
  lga: string | null | undefined,
) => {
  const state = stateById(stateId);
  if (!state) return "Nigeria";
  return lga ? `${lga}, ${state.name}` : state.name;
};
