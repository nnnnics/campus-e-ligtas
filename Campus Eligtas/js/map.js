// Campus E-LIGTAS GIS MAP
// Main Campus: Lapasan, Cagayan de Oro City


// Initialize Map
var map = L.map('map').setView(
[
8.4828,
124.6518
],
17
);


// OpenStreetMap Layer
L.tileLayer(
'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
{
maxZoom:20,
attribution:'© OpenStreetMap'
}

).addTo(map);




// Campus Center Marker

var campus = L.marker(
[
8.4828,
124.6518
]

)
.addTo(map);


campus.bindPopup(

`
<b>Campus E-LIGTAS Main Monitoring Area</b>
<br>
Claro M. Recto Avenue
<br>
Lapasan, Cagayan de Oro City
`

);





// Campus Geofence Boundary
// Adjust coordinates after getting actual campus boundary


var campusBoundary = [

[
8.4834,
124.6512
],

[
8.4834,
124.6525
],

[
8.4822,
124.6525
],

[
8.4822,
124.6512
]


];



L.polygon(
campusBoundary,
{

color:"#b91c1c",

fillColor:"#ef4444",

fillOpacity:0.15

}

)
.addTo(map)

.bindPopup(
"Campus Emergency Monitoring Zone"
);






// E-LIGTAS Building Nodes

var nodes = [


{
name:"Engineering Building",
lat:8.4829,
lng:124.6520,
status:"Normal",
type:"IoT Node Online"
},



{
name:"Library Building",
lat:8.4826,
lng:124.6517,
status:"Earthquake Monitoring",
type:"Vibration Sensor Alert"
},



{
name:"Administration Building",
lat:8.4824,
lng:124.6521,
status:"Fire Alert",
type:"Smoke Sensor Activated"
}



];





nodes.forEach(function(node){



var icon;



if(node.status.includes("Fire"))
{

icon = L.icon({

iconUrl:
'https://cdn-icons-png.flaticon.com/512/785/785116.png',

iconSize:[35,35]

});


}

else if(node.status.includes("Earthquake"))
{


icon=L.icon({

iconUrl:
'https://cdn-icons-png.flaticon.com/512/2913/2913465.png',

iconSize:[35,35]

});


}

else{


icon=L.icon({

iconUrl:
'https://cdn-icons-png.flaticon.com/512/190/190411.png',

iconSize:[30,30]

});


}






var marker=L.marker(

[
node.lat,
node.lng
],

{
icon:icon
}

)
.addTo(map);



marker.bindPopup(

`
<b>${node.name}</b>
<br>

E-LIGTAS Node

<br><br>

Status:
${node.status}

<br>

Device:
${node.type}

`

);



});